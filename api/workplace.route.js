const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const pool = require('../config/database');
const multer = require('multer');
const holdingWp = require('../services/holdingWorkplace.service');

const uploadAvatar = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});

/**
 * TỰ ĐỘNG KHỞI TẠO CƠ SỞ DỮ LIỆU WORKPLACE
 */
(async () => {
    try {
        if (pool && typeof pool.query === 'function') {
            await pool.query(`
                -- Đảm bảo bảng users có cột avatar_url
                ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;

                -- 1. Bảng kênh phòng ban & nhóm làm việc
                CREATE TABLE IF NOT EXISTS workplace_channels (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(100) NOT NULL,
                    slug VARCHAR(100) UNIQUE NOT NULL,
                    description TEXT,
                    icon VARCHAR(50) DEFAULT 'fa-hashtag',
                    type VARCHAR(20) DEFAULT 'PUBLIC', -- 'PUBLIC', 'GROUP', 'ANNOUNCEMENT'
                    is_announcement_only BOOLEAN DEFAULT FALSE,
                    allowed_roles JSONB DEFAULT '[]'::jsonb,
                    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

                -- 2. Bảng thành viên tham gia nhóm chỉ định (Admin phân công)
                CREATE TABLE IF NOT EXISTS workplace_channel_members (
                    channel_id INTEGER REFERENCES workplace_channels(id) ON DELETE CASCADE,
                    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                    added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (channel_id, user_id)
                );

                -- 3. Bảng tin nhắn / bài đăng / tài liệu
                CREATE TABLE IF NOT EXISTS workplace_messages (
                    id SERIAL PRIMARY KEY,
                    channel_id INTEGER REFERENCES workplace_channels(id) ON DELETE CASCADE,
                    sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    sender_name VARCHAR(255) NOT NULL,
                    sender_role VARCHAR(50) DEFAULT 'SALE',
                    recipient_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                    content TEXT NOT NULL,
                    attachments JSONB DEFAULT '[]'::jsonb,
                    is_pinned BOOLEAN DEFAULT FALSE,
                    priority VARCHAR(20) DEFAULT 'NORMAL',
                    reactions JSONB DEFAULT '{}'::jsonb,
                    reply_to_id INTEGER REFERENCES workplace_messages(id) ON DELETE SET NULL,
                    reply_to_sender VARCHAR(255),
                    reply_to_content TEXT,
                    is_edited BOOLEAN DEFAULT FALSE,
                    is_recalled BOOLEAN DEFAULT FALSE,
                    message_type VARCHAR(20) DEFAULT 'TEXT',
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

                -- Đảm bảo các cột mới tồn tại nếu bảng đã được tạo trước đó
                ALTER TABLE workplace_messages ADD COLUMN IF NOT EXISTS reply_to_id INTEGER REFERENCES workplace_messages(id) ON DELETE SET NULL;
                ALTER TABLE workplace_messages ADD COLUMN IF NOT EXISTS reply_to_sender VARCHAR(255);
                ALTER TABLE workplace_messages ADD COLUMN IF NOT EXISTS reply_to_content TEXT;
                ALTER TABLE workplace_messages ADD COLUMN IF NOT EXISTS is_edited BOOLEAN DEFAULT FALSE;
                ALTER TABLE workplace_messages ADD COLUMN IF NOT EXISTS is_recalled BOOLEAN DEFAULT FALSE;
                ALTER TABLE workplace_messages ADD COLUMN IF NOT EXISTS message_type VARCHAR(20) DEFAULT 'TEXT';

                -- 3.1. Bảng lưu Web Push Subscription cho PWA Mobile
                CREATE TABLE IF NOT EXISTS user_push_subscriptions (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                    endpoint TEXT NOT NULL UNIQUE,
                    p256dh TEXT NOT NULL,
                    auth TEXT NOT NULL,
                    user_agent TEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

                -- Đảm bảo UNIQUE (endpoint) cho user_push_subscriptions kể cả khi bảng đã tồn tại từ trước mà thiếu constraint
                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint c
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
                        WHERE c.conrelid = 'user_push_subscriptions'::regclass AND c.contype = 'u' AND a.attname = 'endpoint'
                    ) THEN
                        ALTER TABLE user_push_subscriptions ADD CONSTRAINT user_push_subscriptions_endpoint_key UNIQUE (endpoint);
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END $$;

                -- 3.1.b Bảng lưu VoIP Token cho Apple CallKit PushKit (iOS Native App)
                CREATE TABLE IF NOT EXISTS user_voip_tokens (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                    token TEXT NOT NULL UNIQUE,
                    platform VARCHAR(20) DEFAULT 'ios',
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

                -- 3.2. Bảng ghi nhận tin nhắn đã đọc (Unread Badge Zalo)
                CREATE TABLE IF NOT EXISTS workplace_read_receipts (
                    user_id INTEGER NOT NULL,
                    conversation_type VARCHAR(10) NOT NULL, -- 'CHANNEL' hoặc 'DIRECT'
                    target_id INTEGER NOT NULL,            -- channel_id hoặc direct_user_id
                    last_read_message_id INTEGER NOT NULL DEFAULT 0,
                    read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (user_id, conversation_type, target_id)
                );

                -- 3.3. Bảng quản lý và ghi nhật ký cuộc gọi thoại 1-1 và cuộc gọi nhóm
                CREATE TABLE IF NOT EXISTS workplace_calls (
                    id SERIAL PRIMARY KEY,
                    call_id VARCHAR(64) UNIQUE NOT NULL,
                    channel_id INTEGER,
                    caller_id INTEGER,
                    recipient_id INTEGER,
                    call_type VARCHAR(20) DEFAULT 'DIRECT', -- 'DIRECT' hoặc 'GROUP'
                    status VARCHAR(20) DEFAULT 'RINGING',   -- 'RINGING', 'ACCEPTED', 'REJECTED', 'ENDED', 'MISSED', 'BUSY'
                    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    connected_at TIMESTAMP,
                    ended_at TIMESTAMP,
                    duration_seconds INTEGER DEFAULT 0
                );

                -- 4. Chỉ mục B-Tree tăng tốc truy vấn
                CREATE INDEX IF NOT EXISTS idx_wp_msg_channel_id ON workplace_messages(channel_id, id DESC);
                CREATE INDEX IF NOT EXISTS idx_wp_msg_recipient ON workplace_messages(recipient_id, sender_id, id DESC);
                CREATE INDEX IF NOT EXISTS idx_wp_msg_pinned ON workplace_messages(channel_id, is_pinned);
                CREATE INDEX IF NOT EXISTS idx_wp_chan_members ON workplace_channel_members(channel_id, user_id);
                CREATE INDEX IF NOT EXISTS idx_push_user_id ON user_push_subscriptions(user_id);
                CREATE INDEX IF NOT EXISTS idx_wp_read_receipts ON workplace_read_receipts(user_id, conversation_type, target_id);
                CREATE INDEX IF NOT EXISTS idx_wp_calls_id ON workplace_calls(call_id);

                -- 5. Khởi tạo sẵn các kênh mặc định (Sử dụng WHERE NOT EXISTS tương thích 100% không cần unique constraint)
                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Thông Báo Toàn Công Ty', 'thong-bao', 'Kênh phát hành các thông báo chỉ đạo, chính sách và quyết định từ Ban Giám Đốc', 'fa-bullhorn', 'ANNOUNCEMENT', TRUE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'thong-bao');

                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Phòng Kinh Doanh & Bán Hàng', 'kinh-doanh', 'Trao đổi nội bộ phòng Kinh Doanh, tư vấn khách hàng, báo giá và chốt đơn hàng', 'fa-briefcase', 'PUBLIC', FALSE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'kinh-doanh');

                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Kỹ Thuật & Thi Công EPC', 'ky-thuat', 'Trao đổi bản vẽ, khảo sát mái, xử lý kỹ thuật và tiến độ thi công', 'fa-tools', 'PUBLIC', FALSE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'ky-thuat');

                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Kho Vận & Đóng Gói WMS', 'kho-van', 'Điều phối xuất nhập kho, giao vận thiết bị pin mặt trời và inverter', 'fa-boxes', 'PUBLIC', FALSE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'kho-van');

                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Kế Toán & Tài Chính', 'ke-toan', 'Đối soát thanh toán, tạm ứng, xuất hóa đơn VAT và thu hồi công nợ', 'fa-wallet', 'PUBLIC', FALSE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'ke-toan');

                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Giao Lưu & Trò Chuyện Chung', 'giao-luu', 'Góc thư giãn, sinh nhật và giao lưu gắn kết giữa các thành viên SUNGO', 'fa-coffee', 'PUBLIC', FALSE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'giao-luu');

                -- 6. Tạo sẵn nhóm phối hợp mẫu: "Sale 🤝 Kho Vận (Xử Lý Hàng Gấp)"
                INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only)
                SELECT 'Sale 🤝 Kho Vận (Xử Lý Hàng Gấp)', 'sale-kho-van-gap', 'Kênh phối hợp tức thời giữa đội Kinh Doanh và Thủ Kho: Kiểm tồn thực tế và xuất hàng hỏa tốc', 'fa-handshake', 'GROUP', FALSE
                WHERE NOT EXISTS (SELECT 1 FROM workplace_channels WHERE slug = 'sale-kho-van-gap');
            `);

            // Dọn dẹp các bản ghi tự động gán thành viên cũ (added_by IS NULL) trên nhóm mẫu để tôn trọng phân quyền của Admin
            await pool.query(`
                DELETE FROM workplace_channel_members
                WHERE added_by IS NULL
                  AND channel_id IN (SELECT id FROM workplace_channels WHERE slug = 'sale-kho-van-gap')
                  AND user_id NOT IN (SELECT id FROM users WHERE role IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'))
            `).catch(() => {});

            // Tạo bài đăng chào mừng đầu tiên trong kênh thông báo nếu chưa có
            const chanRes = await pool.query("SELECT id FROM workplace_channels WHERE slug = 'thong-bao' LIMIT 1");
            if (chanRes.rows.length > 0) {
                const chanId = chanRes.rows[0].id;
                const countRes = await pool.query("SELECT COUNT(*) FROM workplace_messages WHERE channel_id = $1", [chanId]);
                if (parseInt(countRes.rows[0].count, 10) === 0) {
                    await pool.query(`
                        INSERT INTO workplace_messages (channel_id, sender_name, sender_role, content, is_pinned, priority)
                        VALUES ($1, 'Ban Giám Đốc SUNGO', 'GIAM_DOC', 
                        '🎉 CHÀO MỪNG TOÀN THỂ CÁN BỘ NHÂN VIÊN ĐẾN VỚI KHÔNG GIAN LÀM VIỆC NỘI BỘ SUNGO WORKPLACE!\n\nKể từ hôm nay, toàn bộ thông báo chỉ đạo, chính sách kinh doanh và trao đổi công việc giữa các phòng ban sẽ được tập trung chính thức về phân hệ Workplace nội bộ này nhằm đảm bảo an toàn tuyệt đối thông tin bảo mật và tốc độ tương tác cao nhất. Chúc toàn thể anh chị em làm việc hiệu quả và bùng nổ doanh số!\n\nTrân trọng,\nBan Giám Đốc Cổ Phần Công Nghệ Năng Lượng SUNGO.',
                        TRUE, 'IMPORTANT');
                    `, [chanId]);
                }
            }
            await holdingWp.ensureCrossCompanyTables(pool);
            console.log("🔌 [Workplace Engine] Khởi tạo CSDL Workplace thành công!");
        }
    } catch (e) {
        console.error("⚠️ [Workplace Engine] Lỗi khởi tạo CSDL:", e.message);
    }
})();

// Helper kiểm tra quyền Quản trị / Giám đốc
function isLeaderOrAdmin(role) {
    const r = String(role || '').toUpperCase().trim();
    return ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR', 'TONG_GIAM_DOC'].includes(r);
}

const CORE_SYSTEM_CHANNEL_SLUGS = new Set([
    'thong-bao', 'kinh-doanh', 'ky-thuat', 'kho-van', 'ke-toan', 'giao-luu'
]);
const ALLOWED_CHANNEL_COLORS = new Set([
    '', 'orange', 'amber', 'emerald', 'blue', 'indigo', 'rose', 'purple', 'teal', 'slate'
]);

const _channelSettingsColsEnsured = new Set();
async function ensureChannelSettingsColumns(dbPool) {
    if (!dbPool || typeof dbPool.query !== 'function') return;
    const tenantKey = (dbPool.getCompanyContext && dbPool.getCompanyContext()?.dbName) || 'HQ';
    if (_channelSettingsColsEnsured.has(tenantKey)) return;
    try {
        await dbPool.query(`
            ALTER TABLE workplace_channels ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT '';
            ALTER TABLE workplace_channels ADD COLUMN IF NOT EXISTS icon_color VARCHAR(30) DEFAULT '';
        `);
        _channelSettingsColsEnsured.add(tenantKey);
    } catch (err) {
        console.warn('[Workplace] Ensure channel settings columns warning:', err.message);
    }
}

function canManageChannel(user, channel) {
    if (!user || !channel) return false;
    if (Boolean(user.is_holding_admin)) return true;
    return channel.type === 'GROUP' && Number(channel.created_by) > 0 && Number(channel.created_by) === Number(user.id);
}

function canDeleteChannel(user, channel) {
    if (!user || !channel) return false;
    if (!Boolean(user.is_holding_admin)) return false;
    if (channel.type !== 'GROUP') return false;
    return !CORE_SYSTEM_CHANNEL_SLUGS.has(String(channel.slug || '').toLowerCase());
}

// Helper chuẩn hóa định dạng thời gian ISO 8601 theo múi giờ Việt Nam (+07:00)
// Do CSDL Postgres cấu hình TimeZone = 'Asia/Ho_Chi_Minh' (GMT+7) cho kiểu TIMESTAMP WITHOUT TIME ZONE,
// và pg typeParser(1114) trả về chuỗi nguyên thủy dạng 'YYYY-MM-DD HH:mm:ss.ffffff' không có hậu tố múi giờ,
// ta gắn hậu tố '+07:00' để trình duyệt & Node.js hiểu đúng đây là giờ Việt Nam (không bị cộng thêm 7 tiếng).
function normalizeCreatedAt(val) {
    if (!val) return val;
    if (val instanceof Date) return val.toISOString();
    let s = String(val).trim();
    if (!s) return s;
    if (s.includes(' ') && !s.includes('T')) s = s.replace(' ', 'T');
    if (!s.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(s)) s += '+07:00';
    return s;
}

function normalizeMessage(m) {
    if (!m) return m;
    if (m.created_at) m.created_at = normalizeCreatedAt(m.created_at);
    if (m.updated_at) m.updated_at = normalizeCreatedAt(m.updated_at);
    return m;
}

// Helper: Tải danh bạ nhân sự toàn Tập đoàn (Hội Sở + tất cả Công ty Con đang hoạt động)
async function loadHoldingDirectory() {
    const hqMeta = holdingWp.getCurrentCompanyMeta();
    const localUsersRes = await pool.query(`
        SELECT u.id, u.username, u.full_name, u.role, u.emp_id, u.avatar_url,
               COALESCE(e.position, u.role) AS position,
               COALESCE(e.department_role, '') AS department,
               COALESCE(e.phone, '') AS phone
        FROM users u
        LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
        WHERE COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
          AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'BLOCKED', 'DELETED', 'NGHI_VIEC')
        ORDER BY u.full_name ASC, u.id ASC
    `);

    const localUsers = (localUsersRes.rows || []).map(u => ({
        id: u.id,
        username: u.username,
        full_name: u.full_name || u.username,
        role: u.role || 'SALE',
        position: u.position || u.role || '',
        department: u.department || '',
        phone: u.phone || '',
        avatar_url: holdingWp.absolutizeMediaUrl(u.avatar_url || '', hqMeta.domain),
        company_code: hqMeta.code,
        company_name: hqMeta.short_name,
        company_color: hqMeta.color
    }));

    const companies = [{
        code: hqMeta.code,
        short_name: hqMeta.short_name,
        name: hqMeta.name,
        domain: hqMeta.domain,
        color: hqMeta.color,
        online: true,
        is_hq: !hqMeta.is_subsidiary,
        users: localUsers
    }];

    if (holdingWp.isSubsidiaryInstance()) {
        return companies;
    }

    try {
        const subRes = await pool.query(`
            SELECT code, name, short_name, domain, internal_url, color
            FROM holding_subsidiaries
            WHERE is_active = TRUE
            ORDER BY id ASC
        `);

        const subTasks = (subRes.rows || []).map(async (sub) => {
            const resp = await holdingWp.fetchInternal(sub.internal_url, '/api/holding/internal/workplace/users', { timeoutMs: 3500 });
            if (resp.ok && resp.data && resp.data.success) {
                const subUsers = (resp.data.users || []).map(u => ({
                    ...u,
                    company_code: String(sub.code || u.company_code || '').toUpperCase(),
                    company_name: sub.short_name || u.company_name || sub.code,
                    company_color: sub.color || u.company_color || '#059669'
                }));
                return {
                    code: String(sub.code).toUpperCase(),
                    short_name: sub.short_name || sub.name,
                    name: sub.name,
                    domain: sub.domain,
                    color: sub.color || '#059669',
                    online: true,
                    is_hq: false,
                    users: subUsers
                };
            }
            return {
                code: String(sub.code).toUpperCase(),
                short_name: sub.short_name || sub.name,
                name: sub.name,
                domain: sub.domain,
                color: sub.color || '#059669',
                online: false,
                is_hq: false,
                error: resp.data?.error || 'Không kết nối được máy chủ công ty con',
                users: []
            };
        });

        const subCompanies = await Promise.all(subTasks);
        companies.push(...subCompanies);
    } catch (e) {
        console.warn('[Workplace] loadHoldingDirectory subsidiaries warning:', e.message);
    }

    return companies;
}

const { isBranchDirector } = require('../middlewares/auth.middleware');

async function getBranchMemberIds(companyCode) {
    const r = await pool.hq.query(
        `SELECT m.user_id, u.role AS hq_role
         FROM user_company_memberships m
         JOIN users u ON u.id = m.user_id
         WHERE UPPER(m.company_code) = UPPER($1) AND m.is_active = TRUE`,
        [companyCode]
    );
    const set = new Set();
    for (const row of r.rows || []) {
        const hqR = String(row.hq_role || '').toUpperCase().trim();
        if (!['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR', 'TONG_GIAM_DOC'].includes(hqR)) {
            set.add(Number(row.user_id));
        }
    }
    return set;
}

/**
 * 0.1 GET /api/workplace/holding-directory
 * Admin Hội sở: danh bạ toàn hệ thống | Giám đốc chi nhánh: CHỈ danh bạ nhân sự thuộc chi nhánh mình
 */
router.get('/holding-directory', async (req, res) => {
    try {
        const isHqAdmin = Boolean(req.user && req.user.is_holding_admin);
        const branchDir = isBranchDirector(req);
        if (!req.user || (!isHqAdmin && !branchDir)) {
            return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở hoặc Giám đốc chi nhánh mới được xem danh bạ tạo nhóm!' });
        }
        if (isHqAdmin) {
            const companies = await loadHoldingDirectory();
            return res.json({ success: true, scope: 'HOLDING', data: { companies } });
        }
        // Giám đốc chi nhánh: chỉ trả về nhân sự thuộc đúng chi nhánh của mình
        const activeCode = String((req.user && req.user.active_company_code) || (req.company && req.company.code) || '').toUpperCase().trim();
        const activeComp = req.company || { code: activeCode, short_name: activeCode, name: activeCode, color: '#059669' };
        const r = await pool.hq.query(
            `SELECT u.id, u.username, u.full_name, u.emp_id, u.avatar_url, u.role AS hq_role, m.role AS branch_role
             FROM user_company_memberships m
             JOIN users u ON u.id = m.user_id
             WHERE UPPER(m.company_code) = UPPER($1) AND m.is_active = TRUE
             ORDER BY u.full_name ASC, u.id ASC`,
            [activeCode]
        );
        const branchUsers = (r.rows || [])
            .filter(u => !['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR', 'TONG_GIAM_DOC'].includes(String(u.hq_role || '').toUpperCase().trim()))
            .map(u => ({
                id: u.id,
                username: u.username,
                full_name: u.full_name || u.username,
                role: u.branch_role || 'SALE',
                position: u.branch_role || 'SALE',
                department: activeComp.short_name || activeCode,
                avatar_url: u.avatar_url || '',
                company_code: activeCode,
                company_name: activeComp.short_name || activeCode,
                company_color: activeComp.color || '#059669'
            }));
        return res.json({
            success: true,
            scope: 'BRANCH',
            data: {
                companies: [{
                    code: activeCode,
                    short_name: activeComp.short_name || activeCode,
                    name: activeComp.name || activeCode,
                    color: activeComp.color || '#059669',
                    online: true,
                    is_hq: false,
                    users: branchUsers
                }]
            }
        });
    } catch (err) {
        console.error('Lỗi GET /api/workplace/holding-directory:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 0.2 GET /api/workplace/cross-order-preview
 * Xem & in phiếu đơn hàng (Báo giá, Xuất kho, Tem thùng) được chia sẻ trong nhóm Liên Công Ty
 */
router.get('/cross-order-preview', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        const targetCompany = String(req.query.company_code || 'HQ').toUpperCase().trim();
        const orderId = parseInt(req.query.order_id, 10);
        const channelId = parseInt(req.query.channel_id, 10) || 0;
        if (!orderId || isNaN(orderId)) {
            return res.status(400).json({ success: false, error: 'Thiếu mã đơn hàng hợp lệ!' });
        }

        const myMeta = holdingWp.getCurrentCompanyMeta();
        const isAdmin = Boolean(req.user && req.user.is_holding_admin);

        // Kiểm tra người dùng thực sự là thành viên kênh đang mở (nếu khác công ty)
        if (targetCompany !== myMeta.code) {
            if (!channelId) {
                return res.status(403).json({ success: false, error: 'Thiếu thông tin nhóm liên công ty để xem đơn hàng này!' });
            }
            if (!holdingWp.isSubsidiaryInstance()) {
                const chanMeta = await getChannelMeta(channelId);
                if (!chanMeta) return res.status(404).json({ success: false, error: 'Kênh không tồn tại!' });
                if (!isAdmin && chanMeta.hasRestrictions && !chanMeta.memberSet.has(req.user.id)) {
                    return res.status(403).json({ success: false, error: 'Bạn không thuộc nhóm này!' });
                }
            } else if (!holdingWp.isFederatedChannelId(channelId)) {
                return res.status(403).json({ success: false, error: 'Chỉ hỗ trợ xem đơn liên công ty trong nhóm Liên Công Ty!' });
            }
        }

        let resp;
        if (targetCompany === myMeta.code) {
            const selfPort = process.env.PORT || 3000;
            resp = await holdingWp.fetchInternal(`http://127.0.0.1:${selfPort}`, `/api/holding/internal/workplace/order-preview/${orderId}`);
        } else if (!holdingWp.isSubsidiaryInstance()) {
            const subRes = await pool.query(`SELECT internal_url FROM holding_subsidiaries WHERE UPPER(code) = $1 AND is_active = TRUE LIMIT 1`, [targetCompany]);
            if (!subRes.rows.length) return res.status(404).json({ success: false, error: `Không tìm thấy công ty con [${targetCompany}]!` });
            resp = await holdingWp.fetchInternal(subRes.rows[0].internal_url, `/api/holding/internal/workplace/order-preview/${orderId}`);
        } else {
            // Công ty con hỏi đơn của HQ (hoặc qua HQ hỏi công ty con khác)
            const hqUrl = holdingWp.getHqInternalUrl();
            const qs = targetCompany !== 'HQ' ? `?target_company=${encodeURIComponent(targetCompany)}` : '';
            resp = await holdingWp.fetchInternal(hqUrl, `/api/holding/internal/workplace/order-preview/${orderId}${qs}`);
        }

        if (!resp.ok || !resp.data || !resp.data.success) {
            return res.status(resp.status || 404).json({ success: false, error: resp.data?.error || 'Không tìm thấy đơn hàng liên công ty!' });
        }
        res.json({ success: true, data: resp.data.order, settings: resp.data.settings || {}, company: resp.data.company || null });
    } catch (err) {
        console.error('Lỗi GET /api/workplace/cross-order-preview:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * GET /api/workplace/proxy-image
 * Proxy hình ảnh để tải về hoặc chia sẻ tránh lỗi CORS từ phía client
 */
router.get('/proxy-image', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
            return res.status(400).send('Invalid image URL');
        }
        const parsed = new URL(url);
        // Bảo mật: Chỉ cho phép proxy từ googleapis hoặc hệ thống sungo
        if (!parsed.hostname.includes('googleapis.com') && !parsed.hostname.includes('sungo.vn')) {
            return res.status(403).send('Forbidden domain');
        }
        const imgRes = await fetch(url);
        if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`);
        const cType = imgRes.headers.get('content-type') || 'image/jpeg';
        res.setHeader('Content-Type', cType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('Access-Control-Allow-Origin', '*');
        const arrayBuffer = await imgRes.arrayBuffer();
        res.send(Buffer.from(arrayBuffer));
    } catch(e) {
        console.error('Lỗi proxy image:', e.message);
        res.status(502).send('Error fetching image');
    }
});

/**
 * 1. GET /api/workplace/channels
 * Lấy danh sách các kênh công khai + các nhóm mà user được phân công tham gia + Danh bạ nhân viên
 * Có đầy đủ số lượng tin nhắn chưa đọc phong cách Zalo, người gửi gần nhất, thời gian tương đối
 */
router.get('/channels', async (req, res) => {
    try {
        const currentUserId = req.user ? req.user.id : -1;
        // Chỉ Admin Hội sở mới mặc định xem tất cả kênh để quản trị; thành viên mới & chi nhánh chỉ thấy kênh được thêm đích danh
        const isHqAdmin = Boolean(req.user && req.user.is_holding_admin);
        const isAdmin = isHqAdmin;
        const customMods = (req.user && Array.isArray(req.user.custom_modules)) ? req.user.custom_modules : [];
        if (!isHqAdmin && customMods.includes('workplace:NONE')) {
            return res.status(403).json({ success: false, error: 'Tài khoản của bạn không được cấp quyền truy cập Workplace!' });
        }

        await holdingWp.ensureCrossCompanyTables(pool);
        await ensureChannelSettingsColumns(pool);
        const currentCompanyMeta = holdingWp.getCurrentCompanyMeta();

        // 1. Lấy danh sách kênh công khai + nhóm được phân công
        // Tối ưu: tin nhắn cuối lấy 1 lần bằng LATERAL (bản cũ chạy 4 truy vấn con riêng cho mỗi kênh),
        // số thành viên tính 1 lần, mốc "đã đọc" JOIN thẳng. Kết quả trả về giữ nguyên như cũ.
        let channelQuery = `
            SELECT c.*, 
                   COALESCE(c.is_cross_company, FALSE) as is_cross_company,
                   (SELECT COUNT(*) FROM workplace_messages m WHERE m.channel_id = c.id) as total_messages,
                   lm.content as last_message,
                   lm.sender_name as last_sender_name,
                   lm.sender_company_name as last_sender_company_name,
                   lm.message_type as last_message_type,
                   lm.created_at as last_activity,
                   CASE
                       WHEN COALESCE(c.is_cross_company, FALSE) = TRUE THEN GREATEST(COALESCE(mc.cnt, 0), COALESCE(xmc.cnt, 0))
                       ELSE COALESCE(mc.cnt, 0)
                   END as member_count,
                   COALESCE(pc.companies, '[]'::jsonb) as participating_companies,
                   EXISTS(SELECT 1 FROM workplace_channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $1) as is_member,
                   (
                       SELECT COUNT(*) 
                       FROM workplace_messages m 
                       WHERE m.channel_id = c.id 
                         AND NOT (UPPER(COALESCE(m.sender_company_code, 'HQ')) = $3 AND COALESCE(m.sender_external_user_id, m.sender_id, -1) = $1)
                         AND m.id > COALESCE(rr.last_read_message_id, 0)
                   ) as unread_count
            FROM workplace_channels c
            LEFT JOIN LATERAL (
                SELECT m.content, m.sender_name, m.sender_company_name, m.message_type, m.created_at
                FROM workplace_messages m WHERE m.channel_id = c.id ORDER BY m.id DESC LIMIT 1
            ) lm ON TRUE
            LEFT JOIN LATERAL (
                SELECT COUNT(*)::int as cnt FROM workplace_channel_members cm WHERE cm.channel_id = c.id
            ) mc ON TRUE
            LEFT JOIN LATERAL (
                SELECT COUNT(*)::int as cnt FROM workplace_cross_company_members x WHERE x.channel_id = c.id
            ) xmc ON TRUE
            LEFT JOIN LATERAL (
                SELECT jsonb_agg(DISTINCT jsonb_build_object(
                    'code', x.company_code,
                    'name', COALESCE(NULLIF(x.company_name, ''), x.company_code),
                    'color', COALESCE(NULLIF(x.company_color, ''), '#f59e0b')
                )) AS companies
                FROM workplace_cross_company_members x
                WHERE x.channel_id = c.id
            ) pc ON TRUE
            LEFT JOIN workplace_read_receipts rr
                   ON rr.user_id = $1 AND rr.conversation_type = 'CHANNEL' AND rr.target_id = c.id
            WHERE $2 = TRUE -- Chỉ Admin Hội sở mới xem toàn bộ kênh để quản lý
               OR EXISTS(SELECT 1 FROM workplace_channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $1) -- Thành viên phải được thêm đích danh vào kênh/nhóm
            ORDER BY 
               CASE WHEN c.type = 'ANNOUNCEMENT' THEN 1 WHEN c.type = 'PUBLIC' THEN 2 ELSE 3 END,
               COALESCE(c.is_cross_company, FALSE) DESC,
               c.id ASC
        `;

        const channelsRes = await pool.query(channelQuery, [currentUserId, isHqAdmin, currentCompanyMeta.code]);

        // 2. Lấy danh bạ người dùng để chat 1-1 (loại bỏ chính mình)
        // Kèm theo tin nhắn gần nhất, người gửi, loại tin nhắn và số tin chưa đọc phong cách Zalo
        // Tối ưu: bản cũ chạy ~7 truy vấn con cho MỖI đồng nghiệp (4 lần tìm tin cuối, 2 lần đếm chưa đọc,
        // thêm 2 lần nữa trong ORDER BY). Nay mỗi đồng nghiệp chỉ tìm tin cuối 1 lần + đếm chưa đọc 1 lần.
        const usersRes = await pool.query(`
            SELECT u.id, u.username, u.full_name, u.role, u.emp_id, u.avatar_url,
                   COALESCE(e.position, u.role) as position,
                   COALESCE(e.department_role, '') as department,
                   COALESCE(e.phone, '') as phone,
                   lm.content as last_message,
                   lm.sender_name as last_sender_name,
                   lm.message_type as last_message_type,
                   lm.created_at as last_activity,
                   uc.cnt as unread_count
            FROM users u
            LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
            LEFT JOIN LATERAL (
                SELECT m.content, m.sender_name, m.message_type, m.created_at
                FROM workplace_messages m
                WHERE m.channel_id IS NULL 
                  AND ((m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1))
                ORDER BY m.id DESC LIMIT 1
            ) lm ON TRUE
            LEFT JOIN workplace_read_receipts rr
                   ON rr.user_id = $1 AND rr.conversation_type = 'DIRECT' AND rr.target_id = u.id
            LEFT JOIN LATERAL (
                SELECT COUNT(*) as cnt FROM workplace_messages m
                WHERE m.channel_id IS NULL 
                  AND m.sender_id = u.id 
                  AND m.recipient_id = $1
                  AND m.id > COALESCE(rr.last_read_message_id, 0)
            ) uc ON TRUE
            WHERE u.id != $1
            ORDER BY 
               COALESCE(uc.cnt, 0) DESC,
               COALESCE(lm.created_at, '1970-01-01'::timestamp) DESC,
               u.full_name ASC
        `, [currentUserId]);

        const normalizedChannels = channelsRes.rows.map(c => {
            if (c.last_activity) c.last_activity = normalizeCreatedAt(c.last_activity);
            c.unread_count = parseInt(c.unread_count, 10) || 0;
            c.member_count = parseInt(c.member_count, 10) || 0;
            c.avatar_url = c.avatar_url || '';
            c.icon_color = c.icon_color || '';
            c.can_manage = canManageChannel(req.user, c);
            c.can_delete = canDeleteChannel(req.user, c);
            return c;
        });

        // Nếu đang chạy trên Công ty Con: kéo thêm các Nhóm Liên Công Ty (tạo từ Hội Sở HQ) mà nhân viên này được thêm vào
        if (holdingWp.isSubsidiaryInstance() && currentUserId > 0) {
            try {
                const hqResp = await holdingWp.fetchInternal(
                    holdingWp.getHqInternalUrl(),
                    `/api/holding/internal/workplace/channels?company_code=${encodeURIComponent(currentCompanyMeta.code)}&user_id=${currentUserId}&is_admin=${isAdmin ? 'true' : 'false'}`,
                    { timeoutMs: 3500 }
                );
                if (hqResp.ok && hqResp.data && hqResp.data.success && Array.isArray(hqResp.data.channels)) {
                    const remoteChans = hqResp.data.channels.map(c => ({
                        ...c,
                        id: holdingWp.toSubChannelId(c.id),
                        hq_channel_id: c.id,
                        type: 'GROUP',
                        is_cross_company: true,
                        is_federated_remote: true,
                        unread_count: parseInt(c.unread_count, 10) || 0,
                        member_count: parseInt(c.member_count, 10) || 0
                    }));
                    // Đặt nhóm Liên Công Ty lên đầu danh sách nhóm phối hợp
                    normalizedChannels.push(...remoteChans);
                }
            } catch (fedErr) {
                console.warn('[Workplace] Fetch federated channels from HQ warning:', fedErr.message);
            }
        }

        const normalizedUsers = usersRes.rows.map(u => {
            if (u.last_activity) u.last_activity = normalizeCreatedAt(u.last_activity);
            u.unread_count = parseInt(u.unread_count, 10) || 0;
            return u;
        });

        res.json({
            success: true,
            data: {
                channels: normalizedChannels,
                direct_users: normalizedUsers,
                is_admin: isAdmin,
                company: currentCompanyMeta
            }
        });
    } catch (err) {
        console.error('Lỗi GET /api/workplace/channels:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 1.1 POST /api/workplace/read
 * Đánh dấu đã đọc tin nhắn cho kênh hoặc người chat 1-1
 */
router.post('/read', async (req, res) => {
    try {
        const currentUserId = req.user ? req.user.id : null;
        if (!currentUserId) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const { conversation_type, target_id, message_id } = req.body;
        const convType = String(conversation_type || '').toUpperCase().trim();
        const targetId = parseInt(target_id, 10);

        if (!['CHANNEL', 'DIRECT'].includes(convType) || !targetId) {
            return res.status(400).json({ success: false, error: 'Tham số không hợp lệ!' });
        }

        // Nếu Công ty Con đánh dấu đã đọc trên Nhóm Liên Công Ty -> chuyển tiếp về HQ
        if (convType === 'CHANNEL' && holdingWp.isFederatedChannelId(targetId)) {
            const meta = holdingWp.getCurrentCompanyMeta();
            const hqChanId = holdingWp.toHqChannelId(targetId);
            const hqMsgId = message_id ? holdingWp.toHqMsgId(message_id) : 0;
            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), '/api/holding/internal/workplace/read', {
                method: 'POST',
                body: {
                    channel_id: hqChanId,
                    company_code: meta.code,
                    user_id: currentUserId,
                    message_id: hqMsgId
                }
            });
            return res.status(resp.ok ? 200 : resp.status).json(resp.data || { success: resp.ok });
        }

        let maxMsgId = parseInt(message_id, 10) || 0;
        if (!maxMsgId) {
            if (convType === 'CHANNEL') {
                const maxRes = await pool.query(
                    "SELECT COALESCE(MAX(id), 0) as max_id FROM workplace_messages WHERE channel_id = $1",
                    [targetId]
                );
                maxMsgId = parseInt(maxRes.rows[0].max_id, 10) || 0;
            } else {
                const maxRes = await pool.query(
                    `SELECT COALESCE(MAX(id), 0) as max_id FROM workplace_messages 
                     WHERE channel_id IS NULL AND ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))`,
                    [currentUserId, targetId]
                );
                maxMsgId = parseInt(maxRes.rows[0].max_id, 10) || 0;
            }
        }

        if (maxMsgId > 0) {
            await pool.query(`
                INSERT INTO workplace_read_receipts (user_id, conversation_type, target_id, last_read_message_id, read_at)
                VALUES ($1, $2, $3, $4, NOW())
                ON CONFLICT (user_id, conversation_type, target_id)
                DO UPDATE SET 
                    last_read_message_id = GREATEST(workplace_read_receipts.last_read_message_id, EXCLUDED.last_read_message_id),
                    read_at = NOW()
            `, [currentUserId, convType, targetId, maxMsgId]);
        }

        res.json({ success: true, last_read_message_id: maxMsgId });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/read:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Bộ đệm SDP Offer/Answer & ICE Candidates cho cuộc gọi đến khi người nhận mở từ màn hình khóa / tab khác
const activeCallSignalingCache = new Map();
setInterval(() => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [k, v] of activeCallSignalingCache.entries()) {
        if (!v || v.updatedAt < cutoff) activeCallSignalingCache.delete(k);
    }
}, 60 * 1000).unref();

/**
 * 1.1b GET /api/workplace/calls/ice-config
 * Trả về STUN/TURN server kèm credential động (HMAC-SHA1) cho WebRTC xuyên NAT/4G
 */
router.get('/calls/ice-config', (req, res) => {
    if (!req.user || !req.user.id) {
        return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
    }
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    const turnHost = (process.env.TURN_HOST || 'app.sungo.vn').trim();
    const turnSecret = (process.env.TURN_SECRET || '').trim();
    const iceServers = [
        { urls: `stun:${turnHost}:3478` },
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ];
    if (turnSecret) {
        const unixExpiry = Math.floor(Date.now() / 1000) + 12 * 3600;
        const username = `${unixExpiry}:${req.user.id}`;
        const credential = crypto.createHmac('sha1', turnSecret).update(username).digest('base64');
        iceServers.push({
            urls: [
                `turn:${turnHost}:3478?transport=udp`,
                `turn:${turnHost}:3478?transport=tcp`,
                `turns:${turnHost}:5349?transport=tcp`
            ],
            username,
            credential
        });
    }
    res.json({ success: true, iceServers });
});

/**
 * 1.2 POST /api/workplace/calls/initiate
 * Bắt đầu cuộc gọi thoại 1-1 hoặc gọi thoại nhóm (WebRTC Audio)
 */
router.post('/calls/initiate', async (req, res) => {
    try {
        const caller = req.user;
        if (!caller || !caller.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const { call_type = 'DIRECT', recipient_id, channel_id } = req.body;
        const callType = String(call_type).toUpperCase() === 'GROUP' ? 'GROUP' : 'DIRECT';
        const callId = 'call_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);

        let targetUserIds = [];
        let channelName = '';

        if (callType === 'DIRECT') {
            const recipientId = parseInt(recipient_id, 10);
            if (!recipientId) return res.status(400).json({ success: false, error: 'Thiếu recipient_id!' });
            targetUserIds = [recipientId];

            await pool.query(`
                INSERT INTO workplace_calls (call_id, caller_id, recipient_id, call_type, status)
                VALUES ($1, $2, $3, 'DIRECT', 'RINGING')
            `, [callId, caller.id, recipientId]);
        } else {
            const chanId = parseInt(channel_id, 10);
            if (!chanId) return res.status(400).json({ success: false, error: 'Thiếu channel_id!' });

            const chanRes = await pool.query("SELECT id, name, type FROM workplace_channels WHERE id = $1", [chanId]);
            if (chanRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Kênh không tồn tại!' });
            channelName = chanRes.rows[0].name;

            // Kiểm tra quyền thành viên trước khi gọi nhóm
            const isCallerAdmin = isLeaderOrAdmin(caller.role);
            const allMemRes = await pool.query("SELECT user_id FROM workplace_channel_members WHERE channel_id = $1", [chanId]);
            const allMemberIds = allMemRes.rows.map(r => r.user_id);
            if (!isCallerAdmin && !allMemberIds.includes(caller.id)) {
                return res.status(403).json({ success: false, error: 'Bạn không phải thành viên của nhóm này!' });
            }

            // Chỉ đổ chuông tới đúng thành viên trong nhóm (loại trừ chính người gọi)
            targetUserIds = allMemberIds.filter(uid => uid !== caller.id);

            await pool.query(`
                INSERT INTO workplace_calls (call_id, channel_id, caller_id, call_type, status)
                VALUES ($1, $2, $3, 'GROUP', 'RINGING')
            `, [callId, chanId, caller.id]);
        }

        // Khởi tạo sẵn bộ đệm signaling với callerId chuẩn để phân loại chính xác callerCandidates / calleeCandidates
        activeCallSignalingCache.set(callId, {
            callerId: caller.id,
            offer: null,
            answer: null,
            callerCandidates: [],
            calleeCandidates: [],
            updatedAt: Date.now()
        });

        // Bắn tín hiệu SSE INCOMING_CALL cho người nhận
        const notificationService = require('../services/notification.service');
        notificationService.broadcastToUsers(targetUserIds, 'call_signal', {
            signal_type: 'INCOMING_CALL',
            call_id: callId,
            call_type: callType,
            caller: {
                id: caller.id,
                username: caller.username,
                full_name: caller.full_name || caller.username,
                role: caller.role
            },
            recipient_id: recipient_id ? parseInt(recipient_id, 10) : null,
            channel_id: channel_id ? parseInt(channel_id, 10) : null,
            channel_name: channelName,
            timestamp: Date.now()
        });

        // Bắn Web Push Notification đánh thức điện thoại người nhận khi tắt app / khóa màn hình
        try {
            const pushService = require('../services/push.service');
            const callerDisplayName = caller.full_name || caller.username || 'Đồng nghiệp';
            const isDirect = callType === 'DIRECT';
            const pushTitle = isDirect 
                ? `📞 Cuộc gọi đến từ ${callerDisplayName}` 
                : `📞 Cuộc gọi nhóm: ${channelName || 'Phòng ban'}`;
            const pushBody = isDirect 
                ? `Đang đổ chuông... Chạm để trả lời cuộc gọi ngay!` 
                : `${callerDisplayName} đang bắt đầu cuộc gọi nhóm. Chạm để tham gia!`;

            const callParams = new URLSearchParams({
                incoming_call_id: callId,
                caller_id: String(caller.id),
                caller_name: callerDisplayName,
                call_type: callType
            });
            if (channel_id) callParams.set('channel_id', String(channel_id));
            if (channelName) callParams.set('channel_name', channelName);

            pushService.sendPushToUsers(targetUserIds, {
                title: pushTitle,
                body: pushBody,
                url: `/dashboard.html#workplace?${callParams.toString()}`,
                tag: `wp-call-${callId}`,
                source: 'workplace',
                signal_type: 'INCOMING_CALL',
                is_call: true,
                call_id: callId,
                caller_id: caller.id,
                caller_name: callerDisplayName,
                caller_role: caller.role || 'Đồng nghiệp SUNGO',
                call_type: callType,
                channel_id: channel_id || null,
                channel_name: channelName || null
            }, caller.id).catch(err => {
                console.warn('⚠️ Lỗi gửi Push cuộc gọi:', err.message);
            });

            // Gửi Apple VoIP Push để kích hoạt màn hình reo chuông CallKit trên iPhone (kể cả khi tắt máy/app)
            if (typeof pushService.sendVoipPushToUsers === 'function') {
                pushService.sendVoipPushToUsers(targetUserIds, {
                    call_id: callId,
                    caller_id: caller.id,
                    caller_name: callerDisplayName,
                    caller_role: caller.role || 'Đồng nghiệp SUNGO',
                    call_type: callType,
                    channel_id: channel_id || null,
                    channel_name: channelName || null
                }, caller.id).catch(err => {
                    console.warn('⚠️ Lỗi gửi Apple VoIP Push cuộc gọi:', err.message);
                });
            }
        } catch (pushErr) {
            console.warn('⚠️ Lỗi khởi tạo Web Push cuộc gọi:', pushErr.message);
        }

        res.json({
            success: true,
            call_id: callId,
            call_type: callType,
            target_count: targetUserIds.length
        });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/calls/initiate:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 1.3 POST /api/workplace/calls/signal
 * Trao đổi WebRTC Offer / Answer / ICE Candidates giữa các client qua SSE
 */
router.post('/calls/signal', async (req, res) => {
    try {
        const caller = req.user;
        if (!caller || !caller.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const { call_id, recipient_id, channel_id, signal } = req.body;
        if (!call_id || !signal) {
            return res.status(400).json({ success: false, error: 'Thiếu call_id hoặc signal data!' });
        }

        let cacheEntry = activeCallSignalingCache.get(call_id);
        if (!cacheEntry) {
            cacheEntry = { callerId: null, offer: null, answer: null, callerCandidates: [], calleeCandidates: [], updatedAt: Date.now() };
            activeCallSignalingCache.set(call_id, cacheEntry);
        }
        cacheEntry.updatedAt = Date.now();
        if (signal.type === 'OFFER' && signal.sdp) {
            cacheEntry.callerId = caller.id;
            cacheEntry.offer = signal.sdp;
        } else if (signal.type === 'ANSWER' && signal.sdp) {
            cacheEntry.answer = signal.sdp;
        } else if (signal.candidate) {
            if (!cacheEntry.callerId || cacheEntry.callerId === caller.id) {
                cacheEntry.callerCandidates.push(signal.candidate);
            } else {
                cacheEntry.calleeCandidates.push(signal.candidate);
            }
        }

        const notificationService = require('../services/notification.service');
        let targetUserIds = [];

        if (recipient_id) {
            targetUserIds = [parseInt(recipient_id, 10)];
        } else if (channel_id) {
            // Group signal: phát cho toàn bộ thành viên trong kênh trừ người gửi
            const memRes = await pool.query(
                "SELECT user_id FROM workplace_channel_members WHERE channel_id = $1 AND user_id != $2",
                [parseInt(channel_id, 10), caller.id]
            );
            if (memRes.rows.length > 0) {
                targetUserIds = memRes.rows.map(r => r.user_id);
            }
        }

        notificationService.broadcastToUsers(targetUserIds, 'call_signal', {
            signal_type: 'WEBRTC_SIGNAL',
            call_id,
            sender_id: caller.id,
            sender_name: caller.full_name || caller.username,
            recipient_id: recipient_id ? parseInt(recipient_id, 10) : null,
            channel_id: channel_id ? parseInt(channel_id, 10) : null,
            signal
        });

        res.json({ success: true });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/calls/signal:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 1.4 POST /api/workplace/calls/respond
 * Phản hồi cuộc gọi: ACCEPT, REJECT, BUSY
 */
router.post('/calls/respond', async (req, res) => {
    try {
        const user = req.user;
        if (!user || !user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const { call_id, action, caller_id } = req.body;
        const safeAction = String(action || '').toUpperCase().trim(); // 'ACCEPT', 'REJECT', 'BUSY'

        if (!call_id || !safeAction) {
            return res.status(400).json({ success: false, error: 'Thiếu call_id hoặc action!' });
        }

        if (safeAction === 'ACCEPT') {
            await pool.query(
                "UPDATE workplace_calls SET status = 'ACCEPTED', connected_at = NOW() WHERE call_id = $1",
                [call_id]
            );
        } else if (['REJECT', 'BUSY'].includes(safeAction)) {
            await pool.query(
                "UPDATE workplace_calls SET status = $1, ended_at = NOW() WHERE call_id = $2",
                [safeAction === 'REJECT' ? 'REJECTED' : 'BUSY', call_id]
            );
        }

        // Bắn tín hiệu lại cho caller_id và đồng bộ tắt chuông trên các thiết bị khác của chính người nhận
        const notificationService = require('../services/notification.service');
        const targetIds = [...new Set([caller_id ? parseInt(caller_id, 10) : null, user.id].filter(Boolean))];

        notificationService.broadcastToUsers(targetIds, 'call_signal', {
            signal_type: 'CALL_RESPONDED',
            call_id,
            action: safeAction,
            respondent_id: user.id,
            respondent_name: user.full_name || user.username
        });

        try {
            const pushService = require('../services/push.service');
            if (typeof pushService.sendCallCancelPushToUsers === 'function') {
                pushService.sendCallCancelPushToUsers([user.id], {
                    call_id,
                    reason: `CALL_${safeAction}`,
                    source: 'workplace'
                }).catch(() => {});
            }
        } catch (_) {}

        res.json({ success: true, action: safeAction });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/calls/respond:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 1.5 POST /api/workplace/calls/end
 * Kết thúc cuộc gọi và ghi nhận thời lượng
 */
router.post('/calls/end', async (req, res) => {
    try {
        const user = req.user;
        if (!user || !user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const { call_id, duration_seconds = 0, recipient_id, channel_id } = req.body;
        if (!call_id) {
            return res.status(400).json({ success: false, error: 'Thiếu call_id!' });
        }

        const duration = Math.max(parseInt(duration_seconds, 10) || 0, 0);

        const callRes = await pool.query(
            "UPDATE workplace_calls SET status = 'ENDED', ended_at = NOW(), duration_seconds = $2 WHERE call_id = $1 RETURNING *",
            [call_id, duration]
        );

        const notificationService = require('../services/notification.service');
        let targetUserIds = null;
        if (recipient_id) {
            targetUserIds = [parseInt(recipient_id, 10)];
        } else if (channel_id) {
            const memRes = await pool.query(
                "SELECT user_id FROM workplace_channel_members WHERE channel_id = $1 AND user_id != $2",
                [parseInt(channel_id, 10), user.id]
            );
            if (memRes.rows.length > 0) targetUserIds = memRes.rows.map(r => r.user_id);
        }

        notificationService.broadcastToUsers(targetUserIds, 'call_signal', {
            signal_type: 'CALL_ENDED',
            call_id,
            duration_seconds: duration,
            ended_by: user.id
        });

        // Dừng ngay màn hình đổ chuông trên các máy Android đang khóa màn hình & cập nhật Cuộc gọi nhỡ nếu chưa bắt máy
        try {
            const pushService = require('../services/push.service');
            if (callRes.rows.length > 0) {
                const call = callRes.rows[0];
                let cancelTargets = [];
                if (call.recipient_id) {
                    cancelTargets = [call.recipient_id, call.caller_id].filter(Boolean);
                } else if (targetUserIds && targetUserIds.length > 0) {
                    cancelTargets = targetUserIds;
                }
                if (cancelTargets.length > 0 && typeof pushService.sendCallCancelPushToUsers === 'function') {
                    pushService.sendCallCancelPushToUsers(cancelTargets, {
                        call_id,
                        reason: 'CALL_ENDED',
                        source: 'workplace'
                    }, user.id).catch(() => {});
                }
                if (duration === 0 && call.caller_id === user.id) {
                    const callerDisplayName = user.full_name || user.username || 'Đồng nghiệp';
                    let missedTargetIds = [];
                    if (call.recipient_id) {
                        missedTargetIds = [call.recipient_id];
                    } else if (targetUserIds && targetUserIds.length > 0) {
                        missedTargetIds = targetUserIds;
                    }
                    if (missedTargetIds.length > 0) {
                        pushService.sendPushToUsers(missedTargetIds, {
                            title: `📞 Cuộc gọi nhỡ từ ${callerDisplayName}`,
                            body: `Bạn có cuộc gọi nhỡ lúc ${new Date().toLocaleTimeString('vi-VN', {hour: '2-digit', minute:'2-digit'})}. Chạm để gọi lại.`,
                            url: `/dashboard.html#workplace`,
                            tag: `wp-call-${call_id}`,
                            source: 'workplace',
                            is_missed_call: true,
                            call_id
                        }, user.id).catch(() => {});
                    }
                }
            }
        } catch (missedErr) {
            console.warn('⚠️ Lỗi gửi Push cuộc gọi nhỡ:', missedErr.message);
        }

        // Tự động chèn thẻ nhật ký cuộc gọi vào workplace_messages
        try {
            const call = callRes.rows[0];
            if (call) {
                let callMsgContent = '';
                if (duration > 0) {
                    const mins = Math.floor(duration / 60);
                    const secs = duration % 60;
                    const durationStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
                    callMsgContent = `📞 Cuộc gọi thoại đã kết thúc • Thời lượng ${durationStr}`;
                } else {
                    callMsgContent = `📞 Cuộc gọi nhỡ`;
                }

                const targetRecipientId = call.recipient_id ? (call.recipient_id === user.id ? call.caller_id : call.recipient_id) : null;

                await pool.query(`
                    INSERT INTO workplace_messages (
                        channel_id, sender_id, sender_name, sender_role, 
                        recipient_id, content, message_type
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, 'CALL')
                `, [
                    call.channel_id,
                    user.id,
                    user.full_name || user.username,
                    user.role,
                    targetRecipientId,
                    callMsgContent
                ]);

                bumpConversationVersion(call.channel_id, targetRecipientId, user.id);
            }
        } catch (msgErr) {
            console.warn('Lỗi chèn thẻ nhật ký cuộc gọi vào chat:', msgErr.message);
        }

        res.json({ success: true, duration_seconds: duration });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/calls/end:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 1.6 GET /api/workplace/calls/status
 * Kiểm tra trạng thái cuộc gọi theo call_id (cho PWA khi mở từ Web Push Notification)
 */
router.get('/calls/status', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const { call_id } = req.query;
        if (!call_id) {
            return res.status(400).json({ success: false, error: 'Thiếu call_id' });
        }

        const callRes = await pool.query(`
            SELECT c.*, 
                   u.username as caller_username, u.full_name as caller_full_name, u.role as caller_role,
                   ch.name as channel_name
            FROM workplace_calls c
            LEFT JOIN users u ON u.id = c.caller_id
            LEFT JOIN workplace_channels ch ON ch.id = c.channel_id
            WHERE c.call_id = $1
        `, [call_id]);

        if (callRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy cuộc gọi!' });
        }

        const call = callRes.rows[0];
        res.json({
            success: true,
            signaling: activeCallSignalingCache.get(call.call_id) || null,
            call: {
                call_id: call.call_id,
                call_type: call.call_type,
                status: call.status,
                caller: {
                    id: call.caller_id,
                    username: call.caller_username,
                    full_name: call.caller_full_name || call.caller_username,
                    role: call.caller_role
                },
                recipient_id: call.recipient_id,
                channel_id: call.channel_id,
                channel_name: call.channel_name,
                started_at: call.started_at,
                connected_at: call.connected_at,
                ended_at: call.ended_at,
                duration_seconds: call.duration_seconds
            }
        });
    } catch (err) {
        console.error('Lỗi GET /api/workplace/calls/status:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 2. POST /api/workplace/channels (Tạo nhóm mới theo phân công - Hỗ trợ Liên Công Ty HQ <-> Công ty Con)
 */
router.post('/channels', async (req, res) => {
    try {
        const isHqAdmin = Boolean(req.user && req.user.is_holding_admin);
        const branchDir = isBranchDirector(req);
        if (!req.user || (!isHqAdmin && !branchDir)) {
            return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở hoặc Giám đốc chi nhánh mới được tạo nhóm làm việc mới!' });
        }

        await holdingWp.ensureCrossCompanyTables(pool);
        let { name, description, icon, type = 'GROUP', member_ids = [], cross_members = [], is_cross_company = false } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ success: false, error: 'Tên nhóm làm việc không được để trống!' });
        }

        // Giám đốc chi nhánh: CHỈ được tạo nhóm nội bộ trong chi nhánh, cấm tạo nhóm liên hệ thống & chỉ thêm thành viên thuộc chi nhánh mình
        if (!isHqAdmin && branchDir) {
            if (is_cross_company) {
                return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở mới có quyền tạo nhóm liên hệ thống!' });
            }
            const activeCode = String((req.user && req.user.active_company_code) || (req.company && req.company.code) || '').toUpperCase().trim();
            const allowedIds = await getBranchMemberIds(activeCode);
            allowedIds.add(Number(req.user.id));
            type = 'GROUP';
            is_cross_company = false;
            member_ids = (Array.isArray(member_ids) ? member_ids : [])
                .map(x => parseInt(x, 10))
                .filter(uid => allowedIds.has(uid));
            cross_members = (Array.isArray(cross_members) ? cross_members : [])
                .filter(m => allowedIds.has(parseInt(m && (m.user_id || m.id), 10)))
                .map(m => ({ ...m, company_code: activeCode }));
            if (!member_ids.includes(Number(req.user.id))) member_ids.push(Number(req.user.id));
        }

        const currentMeta = holdingWp.getCurrentCompanyMeta();
        const isHq = !holdingWp.isSubsidiaryInstance();

        // Chuẩn hóa danh sách thành viên (tương thích ngược cả member_ids cũ và cross_members đa công ty mới)
        const normalizedCross = [];
        const seenKeys = new Set();
        const addMemberEntry = (entry) => {
            const co = String(entry.company_code || currentMeta.code).toUpperCase().trim();
            const uid = parseInt(entry.user_id || entry.id, 10);
            if (!co || !uid || isNaN(uid)) return;
            const key = `${co}:${uid}`;
            if (seenKeys.has(key)) return;
            seenKeys.add(key);
            normalizedCross.push({
                company_code: co,
                company_name: String(entry.company_name || (co === currentMeta.code ? currentMeta.short_name : `SUNGO ${co}`)),
                company_color: String(entry.company_color || (co === currentMeta.code ? currentMeta.color : '#059669')),
                user_id: uid,
                username: String(entry.username || ''),
                full_name: String(entry.full_name || entry.username || ''),
                role: String(entry.role || 'SALE'),
                position: String(entry.position || entry.role || ''),
                avatar_url: String(entry.avatar_url || '')
            });
        };

        if (Array.isArray(cross_members)) {
            cross_members.forEach(addMemberEntry);
        }
        if (Array.isArray(member_ids)) {
            member_ids.forEach(uid => addMemberEntry({ company_code: currentMeta.code, user_id: uid }));
        }

        // Luôn tự động thêm người tạo vào nhóm
        addMemberEntry({
            company_code: currentMeta.code,
            company_name: currentMeta.short_name,
            company_color: currentMeta.color,
            user_id: req.user.id,
            username: req.user.username,
            full_name: req.user.full_name || req.user.username,
            role: req.user.role
        });

        // Bổ sung thông tin tên/role/avatar cho thành viên cục bộ nếu chưa truyền đủ
        const localIds = normalizedCross.filter(m => m.company_code === currentMeta.code).map(m => m.user_id);
        if (localIds.length > 0) {
            const localInfoRes = await pool.query(`
                SELECT u.id, u.username, u.full_name, u.role, u.avatar_url, COALESCE(e.position, u.role) AS position
                FROM users u
                LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
                WHERE u.id = ANY($1::int[])
            `, [localIds]);
            const infoMap = new Map(localInfoRes.rows.map(r => [r.id, r]));
            normalizedCross.forEach(m => {
                if (m.company_code === currentMeta.code && infoMap.has(m.user_id)) {
                    const u = infoMap.get(m.user_id);
                    m.username = m.username || u.username || '';
                    m.full_name = m.full_name || u.full_name || u.username || '';
                    m.role = m.role || u.role || 'SALE';
                    m.position = m.position || u.position || u.role || '';
                    m.avatar_url = m.avatar_url || holdingWp.absolutizeMediaUrl(u.avatar_url || '', currentMeta.domain);
                }
            });
        }

        const hasExternalMembers = isHq && normalizedCross.some(m => m.company_code !== 'HQ');
        const finalIsCrossCompany = Boolean(isHq && (hasExternalMembers || is_cross_company));

        // Tạo slug từ name
        const slug = name.trim().toLowerCase()
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-") + '-' + Math.floor(Math.random() * 1000);

        const result = await pool.query(`
            INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only, is_cross_company, created_by)
            VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7)
            RETURNING *
        `, [name.trim(), slug, description || '', icon || (finalIsCrossCompany ? 'fa-globe' : 'fa-users'), type || 'GROUP', finalIsCrossCompany, req.user.id]);

        const newChannel = result.rows[0];

        // Lưu thành viên cục bộ vào workplace_channel_members
        for (const uid of localIds) {
            await pool.query(`
                INSERT INTO workplace_channel_members (channel_id, user_id, added_by)
                VALUES ($1, $2, $3)
                ON CONFLICT (channel_id, user_id) DO NOTHING
            `, [newChannel.id, uid, req.user.id]);
        }

        // Nếu là nhóm Liên Công Ty trên HQ -> lưu toàn bộ thành viên (HQ + Công ty Con) vào workplace_cross_company_members
        if (finalIsCrossCompany) {
            for (const m of normalizedCross) {
                await pool.query(`
                    INSERT INTO workplace_cross_company_members (
                        channel_id, company_code, company_name, company_color,
                        user_id, username, full_name, role, position, avatar_url, added_by
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                    ON CONFLICT (channel_id, company_code, user_id) DO UPDATE SET
                        company_name = EXCLUDED.company_name,
                        company_color = EXCLUDED.company_color,
                        full_name = EXCLUDED.full_name,
                        role = EXCLUDED.role,
                        position = EXCLUDED.position,
                        avatar_url = EXCLUDED.avatar_url
                `, [
                    newChannel.id, m.company_code, m.company_name, m.company_color,
                    m.user_id, m.username, m.full_name, m.role, m.position, m.avatar_url, req.user.id
                ]);
            }

            // Thông báo ngay cho các Công ty Con để nhóm xuất hiện tức thì trên sidebar nhân viên
            holdingWp.notifySubsidiaryMembers(pool, {
                hqChannelId: newChannel.id,
                channelName: newChannel.name,
                eventType: 'CHANNEL_CREATED',
                noticeText: `${req.user.full_name || 'Ban Giám Đốc'} vừa tạo nhóm Liên Công Ty "${newChannel.name}" và thêm bạn vào nhóm.`
            }).catch(() => {});
        }

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta();
        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'workplace_channels_refresh', {
                action: 'CREATED',
                channel_id: newChannel.id
            });
        } catch (_) {}

        res.json({ 
            success: true, 
            data: newChannel, 
            message: finalIsCrossCompany
                ? `Đã tạo Nhóm Liên Công Ty "${newChannel.name}" với ${normalizedCross.length} thành viên toàn hệ thống!`
                : `Tạo nhóm "${newChannel.name}" với ${localIds.length} thành viên thành công!` 
        });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/channels:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 3. GET /api/workplace/channels/:id/members (Lấy danh sách thành viên của một kênh / nhóm — hỗ trợ Liên Công Ty)
 */
router.get('/channels/:id/members', async (req, res) => {
    try {
        const { id } = req.params;
        await holdingWp.ensureCrossCompanyTables(pool);
        await ensureChannelSettingsColumns(pool);

        // Nếu Công ty Con xem danh sách thành viên của Nhóm Liên Công Ty -> lấy danh sách chỉ đọc từ HQ
        if (holdingWp.isFederatedChannelId(id)) {
            const meta = holdingWp.getCurrentCompanyMeta();
            const isAdmin = req.user && Boolean(req.user && req.user.is_holding_admin);
            const hqChanId = holdingWp.toHqChannelId(id);
            const resp = await holdingWp.fetchInternal(
                holdingWp.getHqInternalUrl(),
                `/api/holding/internal/workplace/channels/${hqChanId}/members?company_code=${encodeURIComponent(meta.code)}&user_id=${req.user?.id || 0}&is_admin=${isAdmin ? 'true' : 'false'}`
            );
            if (!resp.ok || !resp.data || !resp.data.success) {
                return res.status(resp.status || 404).json({ success: false, error: resp.data?.error || 'Không tải được danh sách thành viên nhóm liên công ty!' });
            }
            return res.json({
                success: true,
                data: {
                    channel: { ...resp.data.channel, id: parseInt(id, 10), is_cross_company: true, is_federated_remote: true },
                    is_federated_remote: true,
                    read_only: true,
                    member_ids: [],
                    users: [],
                    cross_members: resp.data.members || []
                }
            });
        }

        const chanRes = await pool.query(`
            SELECT id, name, slug, description, icon,
                   COALESCE(icon_color, '') AS icon_color,
                   COALESCE(avatar_url, '') AS avatar_url,
                   type, is_announcement_only, created_by,
                   COALESCE(is_cross_company, FALSE) AS is_cross_company
            FROM workplace_channels WHERE id = $1
        `, [id]);
        if (chanRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy kênh này!' });
        }
        const chanRow = {
            ...chanRes.rows[0],
            can_manage: canManageChannel(req.user, chanRes.rows[0]),
            can_delete: canDeleteChannel(req.user, chanRes.rows[0])
        };

        const membersRes = await pool.query(`
            SELECT user_id FROM workplace_channel_members WHERE channel_id = $1
        `, [id]);
        const memberIds = membersRes.rows.map(r => r.user_id);

        const usersRes = await pool.query(`
            SELECT u.id, u.username, u.full_name, u.role, u.emp_id, u.avatar_url,
                   COALESCE(e.position, u.role) as position,
                   COALESCE(e.department_role, '') as department,
                   COALESCE(e.phone, '') as phone
            FROM users u
            LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
            ORDER BY u.full_name ASC
        `);

        // Trên HQ: trả kèm thành viên liên công ty & danh bạ toàn hệ thống (HQ + Gia Lai + BMT...)
        let crossMembers = [];
        let companies = null;
        if (!holdingWp.isSubsidiaryInstance()) {
            const cmRes = await pool.query(`
                SELECT company_code, company_name, company_color, user_id, username, full_name, role, position, avatar_url
                FROM workplace_cross_company_members
                WHERE channel_id = $1
                ORDER BY CASE WHEN UPPER(company_code) = 'HQ' THEN 0 ELSE 1 END, company_code ASC, full_name ASC
            `, [id]);
            crossMembers = cmRes.rows || [];
            // Bổ sung thành viên HQ từ workplace_channel_members nếu chưa có trong cross_members
            const seenHq = new Set(crossMembers.filter(x => String(x.company_code).toUpperCase() === 'HQ').map(x => Number(x.user_id)));
            memberIds.forEach(uid => {
                if (!seenHq.has(Number(uid))) {
                    const u = usersRes.rows.find(x => Number(x.id) === Number(uid));
                    crossMembers.push({
                        company_code: 'HQ',
                        company_name: 'Hội Sở SUNGO',
                        company_color: '#f59e0b',
                        user_id: uid,
                        username: u?.username || '',
                        full_name: u?.full_name || u?.username || '',
                        role: u?.role || 'SALE',
                        position: u?.position || u?.role || '',
                        avatar_url: u?.avatar_url || ''
                    });
                }
            });

            if (req.user && Boolean(req.user && req.user.is_holding_admin)) {
                companies = await loadHoldingDirectory();
            }
        }

        res.json({
            success: true,
            data: {
                channel: chanRow,
                member_ids: memberIds,
                users: usersRes.rows,
                cross_members: crossMembers,
                companies
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4. PUT /api/workplace/channels/:id/members (Cập nhật thành viên nhóm — Hỗ trợ cả thành viên HQ & Công ty Con)
 */
router.put('/channels/:id/members', async (req, res) => {
    try {
        const isHqAdmin = Boolean(req.user && req.user.is_holding_admin);
        const branchDir = isBranchDirector(req);
        if (!req.user || (!isHqAdmin && !branchDir)) {
            return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở hoặc Giám đốc chi nhánh mới được quản lý thành viên nhóm!' });
        }

        const { id } = req.params;
        if (holdingWp.isFederatedChannelId(id)) {
            return res.status(403).json({ success: false, error: 'Thành viên của Nhóm Liên Công Ty được điều phối tập trung tại hệ thống Hội Sở (app.sungo.vn)!' });
        }

        await holdingWp.ensureCrossCompanyTables(pool);
        let { member_ids, cross_members } = req.body;
        const isHq = !holdingWp.isSubsidiaryInstance();
        const currentMeta = holdingWp.getCurrentCompanyMeta();

        if (!isHqAdmin && branchDir) {
            const chRes = await pool.query('SELECT id, slug, type, is_cross_company, created_by FROM workplace_channels WHERE id = $1 LIMIT 1', [parseInt(id, 10) || -1]);
            const ch = chRes.rows[0];
            if (!ch) return res.status(404).json({ success: false, error: 'Không tìm thấy nhóm!' });
            if (ch.type !== 'GROUP' || ch.is_cross_company || CORE_SYSTEM_CHANNEL_SLUGS.has(String(ch.slug || '').toLowerCase()) || Number(ch.created_by) !== Number(req.user.id)) {
                return res.status(403).json({ success: false, error: 'Giám đốc chi nhánh chỉ được chỉnh thành viên nhóm nội bộ do chi nhánh tạo!' });
            }
            const activeCode = String((req.user && req.user.active_company_code) || (req.company && req.company.code) || '').toUpperCase().trim();
            const allowedIds = await getBranchMemberIds(activeCode);
            allowedIds.add(Number(req.user.id));
            if (Array.isArray(member_ids)) {
                member_ids = member_ids.map(x => parseInt(x, 10)).filter(uid => allowedIds.has(uid));
                if (!member_ids.includes(Number(req.user.id))) member_ids.push(Number(req.user.id));
            }
            if (Array.isArray(cross_members)) {
                cross_members = cross_members
                    .filter(m => allowedIds.has(parseInt(m && (m.user_id || m.id), 10)))
                    .map(m => ({ ...m, company_code: activeCode }));
            }
        }

        if (!Array.isArray(member_ids) && !Array.isArray(cross_members)) {
            return res.status(400).json({ success: false, error: 'Danh sách thành viên không hợp lệ!' });
        }

        const normalizedCross = [];
        const seenKeys = new Set();
        const addMemberEntry = (entry) => {
            const co = String(entry.company_code || currentMeta.code).toUpperCase().trim();
            const uid = parseInt(entry.user_id || entry.id, 10);
            if (!co || !uid || isNaN(uid)) return;
            const key = `${co}:${uid}`;
            if (seenKeys.has(key)) return;
            seenKeys.add(key);
            normalizedCross.push({
                company_code: co,
                company_name: String(entry.company_name || (co === currentMeta.code ? currentMeta.short_name : `SUNGO ${co}`)),
                company_color: String(entry.company_color || (co === currentMeta.code ? currentMeta.color : '#059669')),
                user_id: uid,
                username: String(entry.username || ''),
                full_name: String(entry.full_name || entry.username || ''),
                role: String(entry.role || 'SALE'),
                position: String(entry.position || entry.role || ''),
                avatar_url: String(entry.avatar_url || '')
            });
        };

        if (Array.isArray(cross_members)) {
            cross_members.forEach(addMemberEntry);
        } else if (Array.isArray(member_ids)) {
            member_ids.forEach(uid => addMemberEntry({ company_code: currentMeta.code, user_id: uid }));
        }

        // Xóa phân công cũ
        await pool.query(`DELETE FROM workplace_channel_members WHERE channel_id = $1`, [id]);
        if (isHq) {
            await pool.query(`DELETE FROM workplace_cross_company_members WHERE channel_id = $1`, [id]);
        }

        const hasAnySelected = normalizedCross.length > 0;
        const hasExternalMembers = isHq && normalizedCross.some(m => m.company_code !== 'HQ');

        if (hasAnySelected) {
            // Đảm bảo Admin người chỉnh sửa vẫn nằm trong nhóm
            addMemberEntry({
                company_code: currentMeta.code,
                company_name: currentMeta.short_name,
                company_color: currentMeta.color,
                user_id: req.user.id,
                username: req.user.username,
                full_name: req.user.full_name || req.user.username,
                role: req.user.role
            });

            const localIds = normalizedCross.filter(m => m.company_code === currentMeta.code).map(m => m.user_id);
            if (localIds.length > 0) {
                const localInfoRes = await pool.query(`
                    SELECT u.id, u.username, u.full_name, u.role, u.avatar_url, COALESCE(e.position, u.role) AS position
                    FROM users u
                    LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
                    WHERE u.id = ANY($1::int[])
                `, [localIds]);
                const infoMap = new Map(localInfoRes.rows.map(r => [r.id, r]));
                normalizedCross.forEach(m => {
                    if (m.company_code === currentMeta.code && infoMap.has(m.user_id)) {
                        const u = infoMap.get(m.user_id);
                        m.username = m.username || u.username || '';
                        m.full_name = m.full_name || u.full_name || u.username || '';
                        m.role = m.role || u.role || 'SALE';
                        m.position = m.position || u.position || u.role || '';
                        m.avatar_url = m.avatar_url || holdingWp.absolutizeMediaUrl(u.avatar_url || '', currentMeta.domain);
                    }
                });
            }

            for (const uid of localIds) {
                await pool.query(`
                    INSERT INTO workplace_channel_members (channel_id, user_id, added_by)
                    VALUES ($1, $2, $3)
                    ON CONFLICT (channel_id, user_id) DO NOTHING
                `, [id, uid, req.user.id]);
            }

            if (isHq && hasExternalMembers) {
                for (const m of normalizedCross) {
                    await pool.query(`
                        INSERT INTO workplace_cross_company_members (
                            channel_id, company_code, company_name, company_color,
                            user_id, username, full_name, role, position, avatar_url, added_by
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                        ON CONFLICT (channel_id, company_code, user_id) DO UPDATE SET
                            company_name = EXCLUDED.company_name,
                            company_color = EXCLUDED.company_color,
                            full_name = EXCLUDED.full_name,
                            role = EXCLUDED.role,
                            position = EXCLUDED.position,
                            avatar_url = EXCLUDED.avatar_url
                    `, [
                        id, m.company_code, m.company_name, m.company_color,
                        m.user_id, m.username, m.full_name, m.role, m.position, m.avatar_url, req.user.id
                    ]);
                }
            }
        }

        if (isHq) {
            await pool.query(`UPDATE workplace_channels SET is_cross_company = $1 WHERE id = $2`, [hasExternalMembers, id]);
            if (hasExternalMembers) {
                const cInfo = await pool.query(`SELECT name FROM workplace_channels WHERE id = $1`, [id]);
                holdingWp.notifySubsidiaryMembers(pool, {
                    hqChannelId: parseInt(id, 10),
                    channelName: cInfo.rows[0]?.name || 'Nhóm Liên Công Ty',
                    eventType: 'MEMBERS_UPDATED',
                    noticeText: `Ban Giám Đốc đã cập nhật thành viên Nhóm Liên Công Ty "${cInfo.rows[0]?.name || ''}".`
                }).catch(() => {});
            }
        }

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta(id);
        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'workplace_channels_refresh', {
                action: 'MEMBERS_UPDATED',
                channel_id: parseInt(id, 10)
            });
        } catch (_) {}

        res.json({ 
            success: true, 
            is_cross_company: hasExternalMembers,
            message: !hasAnySelected
                ? 'Đã mở nhóm này cho toàn bộ nhân viên công ty!' 
                : (hasExternalMembers
                    ? `Đã cập nhật ${normalizedCross.length} thành viên Liên Công Ty cho nhóm!`
                    : `Đã cập nhật phân công ${normalizedCross.length} thành viên cho nhóm!`)
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4.1. PUT /api/workplace/channels/:id (Chỉnh sửa tên, mô tả, icon, màu sắc, ảnh đại diện & chế độ nhắn tin của nhóm/kênh)
 */
router.put('/channels/:id', async (req, res) => {
    try {
        const chanId = parseInt(req.params.id, 10);
        if (!chanId || isNaN(chanId)) {
            return res.status(400).json({ success: false, error: 'ID nhóm không hợp lệ!' });
        }
        if (holdingWp.isFederatedChannelId(req.params.id)) {
            return res.status(403).json({ success: false, error: 'Cài đặt của Nhóm Liên Công Ty được điều phối tập trung tại Hội Sở (app.sungo.vn)!' });
        }

        await holdingWp.ensureCrossCompanyTables(pool);
        await ensureChannelSettingsColumns(pool);

        const existingRes = await pool.query(`
            SELECT id, name, slug, description, icon,
                   COALESCE(icon_color, '') AS icon_color,
                   COALESCE(avatar_url, '') AS avatar_url,
                   type, is_announcement_only, created_by,
                   COALESCE(is_cross_company, FALSE) AS is_cross_company
            FROM workplace_channels WHERE id = $1
        `, [chanId]);

        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy nhóm hoặc kênh này!' });
        }

        const existing = existingRes.rows[0];
        if (!canManageChannel(req.user, existing)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc, Quản trị viên hoặc người tạo nhóm mới có quyền chỉnh sửa cài đặt nhóm!' });
        }

        const body = req.body || {};
        const nextName = body.name !== undefined ? String(body.name || '').trim() : existing.name;
        if (!nextName || nextName.length < 2) {
            return res.status(400).json({ success: false, error: 'Tên nhóm phải có ít nhất 2 ký tự!' });
        }
        if (nextName.length > 100) {
            return res.status(400).json({ success: false, error: 'Tên nhóm không được vượt quá 100 ký tự!' });
        }

        const nextDesc = body.description !== undefined
            ? String(body.description || '').trim().slice(0, 500)
            : (existing.description || '');

        let nextIcon = existing.icon || 'fa-handshake';
        if (body.icon !== undefined) {
            const candidateIcon = String(body.icon || '').trim();
            if (/^fa-[a-z0-9-]+$/.test(candidateIcon)) {
                nextIcon = candidateIcon;
            }
        }

        let nextColor = existing.icon_color || '';
        if (body.icon_color !== undefined) {
            const candidateColor = String(body.icon_color || '').trim().toLowerCase();
            if (ALLOWED_CHANNEL_COLORS.has(candidateColor)) {
                nextColor = candidateColor;
            }
        }

        let nextAvatarUrl = existing.avatar_url || '';
        if (body.avatar_url !== undefined) {
            const candidateAvatar = String(body.avatar_url || '').trim();
            nextAvatarUrl = candidateAvatar;
        }

        const nextAnnouncementOnly = body.is_announcement_only !== undefined
            ? Boolean(body.is_announcement_only)
            : Boolean(existing.is_announcement_only);

        const updRes = await pool.query(`
            UPDATE workplace_channels
            SET name = $1,
                description = $2,
                icon = $3,
                icon_color = $4,
                avatar_url = $5,
                is_announcement_only = $6
            WHERE id = $7
            RETURNING *
        `, [nextName, nextDesc, nextIcon, nextColor, nextAvatarUrl, nextAnnouncementOnly, chanId]);

        const updated = {
            ...updRes.rows[0],
            avatar_url: updRes.rows[0].avatar_url || '',
            icon_color: updRes.rows[0].icon_color || '',
            can_manage: canManageChannel(req.user, updRes.rows[0]),
            can_delete: canDeleteChannel(req.user, updRes.rows[0])
        };

        // Ghi log hệ thống tinh gọn vào khung chat nếu có đổi tên hoặc đổi chế độ khóa nhắn tin
        const actorName = req.user.full_name || req.user.username || 'Quản trị viên';
        const changes = [];
        if (existing.name !== nextName) {
            changes.push(`đổi tên nhóm từ "${existing.name}" thành "${nextName}"`);
        }
        if (Boolean(existing.is_announcement_only) !== nextAnnouncementOnly) {
            changes.push(nextAnnouncementOnly
                ? 'bật chế độ chỉ Ban Giám Đốc / Quản trị viên được gửi tin'
                : 'mở lại quyền nhắn tin cho tất cả thành viên');
        }
        if (changes.length > 0) {
            const sysText = `⚙️ ${actorName} đã ${changes.join(' và ')}.`;
            try {
                const currentMeta = holdingWp.getCurrentCompanyMeta();
                await pool.query(`
                    INSERT INTO workplace_messages (
                        channel_id, sender_id, sender_name, sender_role, content, message_type,
                        sender_company_code, sender_company_name, sender_company_color, sender_external_user_id
                    ) VALUES ($1, $2, $3, $4, $5, 'SYSTEM', $6, $7, $8, $9)
                `, [
                    chanId,
                    req.user.id || null,
                    actorName,
                    req.user.role || 'ADMIN',
                    sysText,
                    currentMeta.code,
                    currentMeta.short_name,
                    currentMeta.color,
                    req.user.id || null
                ]);
            } catch (sysErr) {
                console.warn('[Workplace] Insert channel update system notice warning:', sysErr.message);
            }
        }

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta(chanId);
        if (typeof bumpConversationVersion === 'function') bumpConversationVersion(chanId, null, null);

        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'workplace_channels_refresh', {
                action: 'UPDATED',
                channel_id: chanId,
                channel: updated
            });
        } catch (_) {}

        if (!holdingWp.isSubsidiaryInstance() && updated.is_cross_company) {
            holdingWp.notifySubsidiaryMembers(pool, {
                hqChannelId: chanId,
                channelName: updated.name,
                eventType: 'CHANNEL_UPDATED',
                noticeText: `${actorName} vừa cập nhật thông tin Nhóm Liên Công Ty "${updated.name}".`
            }).catch(() => {});
        }

        res.json({
            success: true,
            data: updated,
            message: `Đã lưu cài đặt nhóm "${updated.name}" thành công!`
        });
    } catch (err) {
        console.error('Lỗi PUT /api/workplace/channels/:id:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4.2. POST /api/workplace/channels/:id/avatar (Tải lên hoặc gỡ ảnh đại diện của nhóm)
 */
router.post('/channels/:id/avatar', uploadAvatar.single('avatar'), async (req, res) => {
    try {
        const chanId = parseInt(req.params.id, 10);
        if (!chanId || isNaN(chanId)) {
            return res.status(400).json({ success: false, error: 'ID nhóm không hợp lệ!' });
        }
        if (holdingWp.isFederatedChannelId(req.params.id)) {
            return res.status(403).json({ success: false, error: 'Ảnh đại diện Nhóm Liên Công Ty được quản trị tại Hội Sở (app.sungo.vn)!' });
        }

        await ensureChannelSettingsColumns(pool);
        const existingRes = await pool.query(`SELECT id, name, slug, type, created_by, COALESCE(is_cross_company, FALSE) AS is_cross_company FROM workplace_channels WHERE id = $1`, [chanId]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy nhóm này!' });
        }
        const existing = existingRes.rows[0];
        if (!canManageChannel(req.user, existing)) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền đổi ảnh đại diện nhóm này!' });
        }

        let avatarUrl = req.body && req.body.avatar_url !== undefined ? String(req.body.avatar_url).trim() : null;
        if (req.file) {
            const googleDriveService = require('../services/googleDrive.service');
            const uploadRes = await googleDriveService.uploadFile({
                buffer: req.file.buffer,
                originalname: req.file.originalname || `group_avatar_${chanId}.jpg`,
                mimetype: req.file.mimetype || 'image/jpeg',
                subfolder: 'avatars'
            });
            avatarUrl = uploadRes.url;
        }

        if (avatarUrl === null) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ảnh để tải lên!' });
        }

        const updRes = await pool.query(`
            UPDATE workplace_channels SET avatar_url = $1 WHERE id = $2 RETURNING *
        `, [avatarUrl, chanId]);

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta(chanId);
        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'workplace_channels_refresh', {
                action: 'UPDATED',
                channel_id: chanId,
                channel: updRes.rows[0]
            });
        } catch (_) {}

        res.json({
            success: true,
            avatar_url: avatarUrl,
            data: updRes.rows[0],
            message: avatarUrl ? 'Đã cập nhật ảnh đại diện nhóm!' : 'Đã chuyển nhóm về dùng biểu tượng!'
        });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/channels/:id/avatar:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4.3. DELETE /api/workplace/channels/:id (Xóa / Giải tán nhóm phối hợp tự tạo)
 */
router.delete('/channels/:id', async (req, res) => {
    try {
        if (!req.user || !Boolean(req.user && req.user.is_holding_admin)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc hoặc Quản trị viên mới được xóa / giải tán nhóm!' });
        }

        const chanId = parseInt(req.params.id, 10);
        if (!chanId || isNaN(chanId)) {
            return res.status(400).json({ success: false, error: 'ID nhóm không hợp lệ!' });
        }
        if (holdingWp.isFederatedChannelId(req.params.id)) {
            return res.status(403).json({ success: false, error: 'Vui lòng giải tán Nhóm Liên Công Ty tại Hội Sở (app.sungo.vn)!' });
        }

        await holdingWp.ensureCrossCompanyTables(pool);
        const existingRes = await pool.query(`
            SELECT id, name, slug, type, COALESCE(is_cross_company, FALSE) AS is_cross_company
            FROM workplace_channels WHERE id = $1
        `, [chanId]);

        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy nhóm cần xóa!' });
        }

        const existing = existingRes.rows[0];
        if (!canDeleteChannel(req.user, existing)) {
            return res.status(400).json({
                success: false,
                error: 'Không thể xóa kênh phòng ban mặc định của hệ thống! Bạn chỉ có thể giải tán các Nhóm phối hợp.'
            });
        }

        // Thông báo cho các Công ty Con trước khi xóa danh sách cross-members
        if (!holdingWp.isSubsidiaryInstance() && existing.is_cross_company) {
            const actorName = req.user.full_name || req.user.username || 'Ban Giám Đốc';
            await holdingWp.notifySubsidiaryMembers(pool, {
                hqChannelId: chanId,
                channelName: existing.name,
                eventType: 'CHANNEL_DELETED',
                noticeText: `${actorName} đã giải tán Nhóm Liên Công Ty "${existing.name}".`
            }).catch(() => {});
        }

        await pool.query(`DELETE FROM workplace_read_receipts WHERE conversation_type = 'CHANNEL' AND target_id = $1`, [chanId]).catch(() => {});
        await pool.query(`DELETE FROM workplace_cross_read_receipts WHERE channel_id = $1`, [chanId]).catch(() => {});
        await pool.query(`DELETE FROM workplace_cross_company_members WHERE channel_id = $1`, [chanId]).catch(() => {});
        await pool.query(`DELETE FROM workplace_channels WHERE id = $1`, [chanId]);

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta(chanId);
        if (typeof bumpConversationVersion === 'function') bumpConversationVersion(chanId, null, null);

        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'workplace_channels_refresh', {
                action: 'DELETED',
                channel_id: chanId
            });
        } catch (_) {}

        res.json({
            success: true,
            deleted_id: chanId,
            message: `Đã giải tán nhóm "${existing.name}" thành công!`
        });
    } catch (err) {
        console.error('Lỗi DELETE /api/workplace/channels/:id:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ========================================================
// SMART MULTI-INSTANCE CACHING (Giảm >95% DB Queries & Egress)
// ========================================================

// 1. Cache thông tin kênh và danh sách thành viên (TTL: 10 phút)
const channelMetaCache = new Map(); // chanId -> { id, name, type, memberSet, hasRestrictions, expiresAt }

async function getChannelMeta(chanId) {
    const now = Date.now();
    const cached = channelMetaCache.get(chanId);
    if (cached && now < cached.expiresAt) {
        return cached;
    }
    const chanRes = await pool.query("SELECT id, type, name FROM workplace_channels WHERE id = $1", [chanId]);
    if (chanRes.rows.length === 0) return null;

    const membersRes = await pool.query("SELECT user_id FROM workplace_channel_members WHERE channel_id = $1", [chanId]);
    const memberSet = new Set(membersRes.rows.map(r => r.user_id));
    
    const meta = {
        id: chanRes.rows[0].id,
        name: chanRes.rows[0].name,
        type: chanRes.rows[0].type,
        memberSet,
        hasRestrictions: chanRes.rows[0].type !== 'ANNOUNCEMENT' || memberSet.size > 0,
        expiresAt: now + 10 * 60 * 1000
    };
    channelMetaCache.set(chanId, meta);
    return meta;
}

function invalidateChannelMeta(chanId = null) {
    if (chanId) channelMetaCache.delete(parseInt(chanId, 10));
    else channelMetaCache.clear();
}

// 2. Cache tin nhắn ghim của mỗi kênh (TTL: 10 phút)
const pinnedCache = new Map(); // chanId -> { pinned, expiresAt }

async function getPinnedMessage(chanId) {
    const now = Date.now();
    const cached = pinnedCache.get(chanId);
    if (cached && now < cached.expiresAt) {
        return cached.pinned;
    }
    const pinRes = await pool.query(`
        SELECT m.*, COALESCE(u.full_name, m.sender_name) as sender_full_name,
               COALESCE(NULLIF(u.avatar_url, ''), m.sender_avatar_override) as sender_avatar_url
        FROM workplace_messages m
        LEFT JOIN users u ON m.sender_id = u.id
        WHERE m.channel_id = $1 AND m.is_pinned = TRUE
        ORDER BY m.id DESC LIMIT 1
    `, [chanId]);
    const pinned = pinRes.rows.length > 0 ? normalizeMessage(pinRes.rows[0]) : null;
    pinnedCache.set(chanId, { pinned, expiresAt: now + 10 * 60 * 1000 });
    return pinned;
}

function invalidatePinnedMessage(chanId) {
    if (chanId) pinnedCache.delete(parseInt(chanId, 10));
    else pinnedCache.clear();
}

// 3. Cache danh sách tin nhắn gần nhất và version xác định (TTL: 5 giây)
// Giúp 10 tabs hoặc nhiều người cùng kênh không spam DB, phản hồi 0.1ms từ RAM
const messagesCache = new Map(); // convKey -> { messages, pinned, version, expiresAt }

function getConversationKey(channelId, directUserId, currentUserId) {
    if (channelId) return `chan_${channelId}`;
    if (directUserId && currentUserId) {
        const u1 = Math.min(parseInt(directUserId, 10), parseInt(currentUserId, 10));
        const u2 = Math.max(parseInt(directUserId, 10), parseInt(currentUserId, 10));
        return `dm_${u1}_${u2}`;
    }
    return null;
}

// Tạo version xác định (Deterministic Version) từ nội dung thực tế
// Nhờ đó MỌI instance Cloud Run đều tính ra CÙNG 1 version, chấm dứt triệt để lỗi lệch cache ping-pong!
function computeDeterministicVersion(messages) {
    if (!messages || messages.length === 0) return 'v0';
    const latest = messages[messages.length - 1];
    const first = messages[0];
    const latestUpd = latest.updated_at || latest.created_at || '';
    return `${first.id}_${latest.id}_${messages.length}_${latestUpd}`;
}

function bumpConversationVersion(channelId, directUserId, currentUserId) {
    const key = getConversationKey(channelId, directUserId, currentUserId);
    if (key) {
        messagesCache.delete(key);
    }
    if (channelId) {
        invalidatePinnedMessage(parseInt(channelId, 10));
    }
}

/**
 * 5. GET /api/workplace/messages
 * Lấy tin nhắn theo kênh/nhóm hoặc theo người nhắn 1-1
 * Query: ?channel_id=1 hoặc ?direct_user_id=5 &v=version
 */
router.get('/messages', async (req, res) => {
    try {
        const { channel_id, direct_user_id, before_id, limit = 50, v } = req.query;
        const currentUserId = req.user ? req.user.id : -1;
        const isAdmin = req.user && Boolean(req.user && req.user.is_holding_admin);
        const customMods = (req.user && Array.isArray(req.user.custom_modules)) ? req.user.custom_modules : [];
        if (!isAdmin && customMods.includes('workplace:NONE')) {
            return res.status(403).json({ success: false, error: 'Tài khoản của bạn không được cấp quyền truy cập Workplace!' });
        }
        const queryLimit = Math.min(parseInt(limit, 10) || 50, 100);

        // Nếu Công ty Con đọc tin nhắn của Nhóm Liên Công Ty -> chuyển tiếp sang máy chủ HQ
        if (channel_id && holdingWp.isFederatedChannelId(channel_id)) {
            const meta = holdingWp.getCurrentCompanyMeta();
            const hqChanId = holdingWp.toHqChannelId(channel_id);
            const params = new URLSearchParams({
                channel_id: String(hqChanId),
                company_code: meta.code,
                user_id: String(currentUserId),
                is_admin: isAdmin ? 'true' : 'false',
                limit: String(queryLimit)
            });
            if (before_id) params.set('before_id', String(holdingWp.toHqMsgId(before_id)));
            if (v) params.set('v', String(v));

            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), `/api/holding/internal/workplace/messages?${params.toString()}`);
            if (!resp.ok || !resp.data || !resp.data.success) {
                return res.status(resp.status || 502).json(resp.data || { success: false, error: 'Không thể tải tin nhắn liên công ty từ Hội Sở!' });
            }
            if (resp.data.unchanged) {
                return res.json({ success: true, unchanged: true, v: resp.data.v });
            }
            const hqDomain = resp.data.hq_domain || 'app.sungo.vn';
            const mappedMsgs = (resp.data.data?.messages || []).map(m => holdingWp.offsetMessageForSub(m, hqDomain));
            const mappedPinned = resp.data.data?.pinned ? holdingWp.offsetMessageForSub(resp.data.data.pinned, hqDomain) : null;
            return res.json({
                success: true,
                v: resp.data.v,
                data: { messages: mappedMsgs, pinned: mappedPinned }
            });
        }

        const convKey = getConversationKey(channel_id, direct_user_id, currentUserId);
        const now = Date.now();

        // 1. BẢO MẬT: Kiểm tra phân quyền thành viên nhóm TRƯỚC KHI đọc RAM cache
        if (channel_id) {
            const chanId = parseInt(channel_id, 10);
            const chanMeta = await getChannelMeta(chanId);
            if (!chanMeta) {
                return res.status(404).json({ success: false, error: 'Không tìm thấy kênh này!' });
            }
            if (!isAdmin && chanMeta.hasRestrictions && !chanMeta.memberSet.has(currentUserId)) {
                return res.status(403).json({ success: false, error: 'Bạn không thuộc danh sách thành viên của nhóm này!' });
            }
        }

        // 2. Kiểm tra RAM cache nếu đã qua bước phân quyền và không phải cuộn lên xem tin cũ (before_id)
        if (convKey && !before_id) {
            const cached = messagesCache.get(convKey);
            if (cached && now < cached.expiresAt) {
                if (v && v === cached.version) {
                    return res.json({ success: true, unchanged: true, v: cached.version });
                }
                return res.json({
                    success: true,
                    v: cached.version,
                    data: {
                        messages: cached.messages,
                        pinned: cached.pinned
                    }
                });
            }
        }

        // 3. Thực hiện truy vấn tin nhắn từ DB
        let query = '';
        let params = [];

        if (direct_user_id) {
            // Cuộc trò chuyện 1-1 riêng tư giữa 2 nhân viên
            const targetId = parseInt(direct_user_id, 10);
            query = `
                SELECT m.*, 
                       u_sender.username as sender_username,
                       u_sender.full_name as sender_full_name,
                       u_sender.avatar_url as sender_avatar_url,
                       u_rec.full_name as recipient_full_name,
                       u_rec.avatar_url as recipient_avatar_url
                FROM workplace_messages m
                LEFT JOIN users u_sender ON m.sender_id = u_sender.id
                LEFT JOIN users u_rec ON m.recipient_id = u_rec.id
                WHERE ((m.sender_id = $1 AND m.recipient_id = $2)
                   OR (m.sender_id = $2 AND m.recipient_id = $1))
            `;
            params = [currentUserId, targetId];

            if (before_id) {
                params.push(parseInt(before_id, 10));
                query += ` AND m.id < $${params.length}`;
            }

            params.push(queryLimit);
            query += ` ORDER BY m.id DESC LIMIT $${params.length}`;
        } else if (channel_id) {
            const chanId = parseInt(channel_id, 10);
            query = `
                SELECT m.*, 
                       COALESCE(u.username, '') as sender_username,
                       COALESCE(u.full_name, m.sender_name) as sender_full_name,
                       COALESCE(NULLIF(u.avatar_url, ''), m.sender_avatar_override) as sender_avatar_url
                FROM workplace_messages m
                LEFT JOIN users u ON m.sender_id = u.id
                WHERE m.channel_id = $1
            `;
            params = [chanId];

            if (before_id) {
                params.push(parseInt(before_id, 10));
                query += ` AND m.id < $${params.length}`;
            }

            params.push(queryLimit);
            query += ` ORDER BY m.id DESC LIMIT $${params.length}`;
        } else {
            return res.status(400).json({ success: false, error: 'Thiếu tham số channel_id hoặc direct_user_id!' });
        }

        const result = await pool.query(query, params);
        const messages = result.rows.map(normalizeMessage).reverse();

        // Lấy thông báo ghim từ Cache (hoặc nạp DB nếu chưa có)
        let pinnedMessage = null;
        if (channel_id) {
            pinnedMessage = await getPinnedMessage(parseInt(channel_id, 10));
        }

        const computedVersion = computeDeterministicVersion(messages);

        // Lưu vào RAM cache (TTL 5 giây) để phục vụ các yêu cầu polling tiếp theo tức thì
        if (convKey && !before_id) {
            messagesCache.set(convKey, {
                messages,
                pinned: pinnedMessage,
                version: computedVersion,
                expiresAt: now + 60 * 1000 // 60 giây RAM cache
            });
        }

        // Nếu client gửi version trùng khớp với phiên bản hiện hành -> Thoát ngay (0 byte truyền tin nhắn)
        if (v && v === computedVersion && !before_id) {
            return res.json({
                success: true,
                unchanged: true,
                v: computedVersion
            });
        }

        res.json({
            success: true,
            v: computedVersion,
            data: {
                messages,
                pinned: pinnedMessage
            }
        });
    } catch (err) {
        console.error('Lỗi GET /api/workplace/messages:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 6. POST /api/workplace/messages
 * Gửi tin nhắn mới / Đăng thông báo
 */
router.post('/messages', async (req, res) => {
    try {
        const { 
            channel_id, direct_user_id, content, attachments, priority = 'NORMAL', is_pinned = false,
            reply_to_id, reply_to_sender, reply_to_content, message_type = 'TEXT'
        } = req.body;
        const currentUserId = req.user ? req.user.id : null;
        const senderName = req.user ? (req.user.full_name || req.user.username) : 'Nhân Viên SUNGO';
        const senderRole = req.user ? req.user.role : 'SALE';
        const isAdmin = req.user && Boolean(req.user && req.user.is_holding_admin);

        if (!content || !content.trim()) {
            if (!Array.isArray(attachments) || attachments.length === 0) {
                return res.status(400).json({ success: false, error: 'Nội dung tin nhắn hoặc tài liệu đính kèm không được để trống!' });
            }
        }

        const cleanContent = (content || '').trim();
        const safeAttachments = Array.isArray(attachments) ? attachments : [];
        const cleanMsgType = ['TEXT', 'AUDIO', 'FILE', 'IMAGE', 'ORDER_CARD', 'PRINT_SLIP'].includes(message_type) ? message_type : 'TEXT';

        let finalReplyToId = reply_to_id ? parseInt(reply_to_id, 10) : null;
        let finalReplyToSender = reply_to_sender || null;
        let finalReplyToContent = reply_to_content || null;

        if (finalReplyToId && (!finalReplyToSender || !finalReplyToContent)) {
            try {
                const parentRes = await pool.query("SELECT sender_name, content FROM workplace_messages WHERE id = $1", [finalReplyToId]);
                if (parentRes.rows.length > 0) {
                    finalReplyToSender = finalReplyToSender || parentRes.rows[0].sender_name;
                    finalReplyToContent = finalReplyToContent || parentRes.rows[0].content;
                }
            } catch(e) {}
        }

        const customMods = (req.user && Array.isArray(req.user.custom_modules)) ? req.user.custom_modules : [];
        if (!isAdmin && customMods.includes('workplace:NONE')) {
            return res.status(403).json({ success: false, error: 'Tài khoản của bạn không có quyền sử dụng Workplace!' });
        }

        const currentMeta = holdingWp.getCurrentCompanyMeta();

        // Nếu Công ty Con gửi tin nhắn vào Nhóm Liên Công Ty -> chuyển tiếp về HQ lưu tập trung & phát SSE toàn hệ thống
        if (channel_id && holdingWp.isFederatedChannelId(channel_id)) {
            let myAvatarUrl = '';
            try {
                const avRes = await pool.query("SELECT avatar_url FROM users WHERE id = $1", [currentUserId]);
                if (avRes.rows.length > 0) myAvatarUrl = avRes.rows[0].avatar_url || '';
            } catch (e) {}

            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), '/api/holding/internal/workplace/messages', {
                method: 'POST',
                timeoutMs: 6000,
                body: {
                    channel_id: holdingWp.toHqChannelId(channel_id),
                    company_code: currentMeta.code,
                    company_name: currentMeta.short_name,
                    company_color: currentMeta.color,
                    company_domain: currentMeta.domain,
                    user_id: currentUserId,
                    username: req.user?.username || '',
                    full_name: senderName,
                    role: senderRole,
                    avatar_url: holdingWp.absolutizeMediaUrl(myAvatarUrl, currentMeta.domain),
                    is_admin: isAdmin,
                    content: cleanContent,
                    attachments: holdingWp.absolutizeAttachments(safeAttachments, currentMeta.domain),
                    priority,
                    is_pinned,
                    reply_to_id: finalReplyToId ? holdingWp.toHqMsgId(finalReplyToId) : null,
                    reply_to_sender: finalReplyToSender,
                    reply_to_content: finalReplyToContent,
                    message_type: cleanMsgType
                }
            });
            if (!resp.ok || !resp.data || !resp.data.success) {
                return res.status(resp.status || 502).json(resp.data || { success: false, error: 'Không thể gửi tin nhắn liên công ty tới Hội Sở!' });
            }
            const mapped = holdingWp.offsetMessageForSub(resp.data.data, 'app.sungo.vn');
            return res.json({ success: true, data: mapped, message: resp.data.message || 'Gửi tin nhắn thành công!' });
        }

        // Kiểm tra quyền nếu là kênh chỉ thông báo (Announcement Only) hoặc nhóm giới hạn thành viên
        let isCrossCompanyChan = false;
        let chanNameForNotify = 'Kênh chung';
        if (channel_id) {
            const chanCheck = await pool.query("SELECT is_announcement_only, type, name, COALESCE(is_cross_company, FALSE) AS is_cross_company FROM workplace_channels WHERE id = $1", [channel_id]);
            if (chanCheck.rows.length > 0) {
                const chan = chanCheck.rows[0];
                isCrossCompanyChan = Boolean(chan.is_cross_company);
                chanNameForNotify = chan.name || 'Kênh chung';
                if (chan.is_announcement_only && !isAdmin) {
                    return res.status(403).json({
                        success: false,
                        error: `⛔ Kênh "${chan.name}" là kênh phát thanh chỉ đạo. Chỉ có Ban Giám Đốc và Quản trị viên mới có quyền đăng thông báo!`
                    });
                }
                if (!isAdmin) {
                    const memberCountRes = await pool.query(
                        "SELECT COUNT(*) FROM workplace_channel_members WHERE channel_id = $1",
                        [channel_id]
                    );
                    const hasRestrictions = chan.type !== 'ANNOUNCEMENT' || parseInt(memberCountRes.rows[0].count, 10) > 0;
                    if (hasRestrictions) {
                        const memberCheck = await pool.query(
                            "SELECT 1 FROM workplace_channel_members WHERE channel_id = $1 AND user_id = $2",
                            [channel_id, currentUserId]
                        );
                        if (memberCheck.rows.length === 0) {
                            return res.status(403).json({ success: false, error: 'Bạn không có quyền gửi tin nhắn vào nhóm này!' });
                        }
                    }
                }
            }
        }

        const shouldPin = is_pinned && isAdmin;

        // Chống spam / gửi lặp tin nhắn (Deduplication trong 2.5 giây)
        const dupCheck = await pool.query(`
            SELECT id, channel_id, recipient_id, content, created_at
            FROM workplace_messages
            WHERE sender_id = $1
              AND (channel_id = $2 OR (channel_id IS NULL AND $2 IS NULL))
              AND (recipient_id = $3 OR (recipient_id IS NULL AND $3 IS NULL))
              AND content = $4
              AND created_at >= NOW() - INTERVAL '2.5 seconds'
            ORDER BY id DESC LIMIT 1
        `, [
            currentUserId,
            channel_id ? parseInt(channel_id, 10) : null,
            direct_user_id ? parseInt(direct_user_id, 10) : null,
            cleanContent
        ]);

        if (dupCheck.rows.length > 0) {
            return res.json({ success: true, data: normalizeMessage(dupCheck.rows[0]), message: 'Tin nhắn đã được gửi thành công!' });
        }

        // Chèn tin nhắn mới (bao gồm reply, message_type và định danh công ty gửi)
        const insertRes = await pool.query(`
            INSERT INTO workplace_messages (
                channel_id, sender_id, sender_name, sender_role, 
                recipient_id, content, attachments, priority, is_pinned,
                reply_to_id, reply_to_sender, reply_to_content, message_type,
                sender_company_code, sender_company_name, sender_company_color, sender_external_user_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
            RETURNING *
        `, [
            channel_id ? parseInt(channel_id, 10) : null,
            currentUserId,
            senderName,
            senderRole,
            direct_user_id ? parseInt(direct_user_id, 10) : null,
            cleanContent,
            JSON.stringify(safeAttachments),
            priority,
            shouldPin,
            finalReplyToId,
            finalReplyToSender,
            finalReplyToContent,
            cleanMsgType,
            currentMeta.code,
            currentMeta.short_name,
            currentMeta.color,
            currentUserId
        ]);

        const newMsg = normalizeMessage(insertRes.rows[0]);
        let senderAvatarUrl = null;
        try {
            const senderRes = await pool.query("SELECT avatar_url FROM users WHERE id = $1", [currentUserId]);
            if (senderRes.rows.length > 0) senderAvatarUrl = senderRes.rows[0].avatar_url || null;
        } catch(e) {}
        newMsg.sender_avatar_url = senderAvatarUrl;

        // Phát thông báo thời gian thực tới ĐÚNG thành viên có quyền
        let targetRecipientIds = [];
        try {
            const notificationService = require('../services/notification.service');
            let notifTitle = `💬 Tin nhắn từ ${senderName}`;
            let notifLink = direct_user_id ? `#workplace?direct_user_id=${currentUserId}` : `#workplace?channel_id=${channel_id}`;
            let notifBody = cleanContent.length > 80 ? (cleanContent.substring(0, 80) + '...') : cleanContent;

            if (cleanMsgType === 'AUDIO') {
                notifBody = '🎙️ [Tin nhắn thoại ghi âm]';
            } else if (!notifBody && safeAttachments.length > 0) {
                notifBody = `[Đã gửi ${safeAttachments.length} tệp đính kèm / hình ảnh]`;
            }

            if (finalReplyToId && finalReplyToSender) {
                notifBody = `[Trả lời ${finalReplyToSender}]: ${notifBody}`;
            }

            let chanType = 'GROUP';
            if (channel_id) {
                const chanRes = await pool.query("SELECT name, type FROM workplace_channels WHERE id = $1", [channel_id]);
                const chanName = chanRes.rows[0] ? chanRes.rows[0].name : 'Kênh chung';
                if (chanRes.rows[0] && chanRes.rows[0].type) chanType = chanRes.rows[0].type;
                notifTitle = `💬 [${chanName}] ${senderName}`;
            }

            // 1. Xác định danh sách thành viên được phép nhận thông báo (chỉ nhóm tham gia hoặc nhắn tin riêng)
            if (direct_user_id) {
                targetRecipientIds = [parseInt(direct_user_id, 10)];
            } else if (channel_id) {
                const membersRes = await pool.query(`
                    SELECT cm.user_id
                    FROM workplace_channel_members cm
                    JOIN users u ON u.id = cm.user_id
                    WHERE cm.channel_id = $1
                      AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
                      AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED')
                      AND COALESCE(u.custom_modules::text, '') NOT LIKE '%"workplace:NONE"%'
                `, [channel_id]);
                if (membersRes.rows.length > 0) {
                    targetRecipientIds = membersRes.rows.map(r => r.user_id);
                } else if (chanType === 'ANNOUNCEMENT') {
                    const allUsers = await pool.query(`
                        SELECT u.id FROM users u
                        WHERE COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
                          AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED')
                          AND COALESCE(u.custom_modules::text, '') NOT LIKE '%"workplace:NONE"%'
                    `);
                    targetRecipientIds = allUsers.rows.map(r => r.id);
                } else {
                    targetRecipientIds = [];
                }
            }
            targetRecipientIds = targetRecipientIds.filter(uid => uid && uid !== currentUserId);

            // 2. Tạo thông báo trong app & phát SSE tới ĐÚNG thành viên
            notificationService.createNotification({
                type: 'MESSAGE',
                title: notifTitle,
                body: notifBody,
                link: notifLink,
                sender_id: currentUserId,
                sender_name: senderName,
                recipient_id: direct_user_id ? parseInt(direct_user_id, 10) : null,
                target_user_ids: targetRecipientIds,
                target_roles: [],
                data: {
                    message_id: newMsg.id,
                    channel_id: channel_id ? parseInt(channel_id, 10) : null,
                    direct_user_id: direct_user_id ? parseInt(direct_user_id, 10) : null
                }
            }).catch(e => console.error('Notification error on message:', e.message));

            // 3. Gửi Web Push Notification chạy ngầm tới đúng người nhận (chỉ khi có người nhận hợp lệ)
            if (targetRecipientIds.length > 0) {
                try {
                    const pushService = require('../services/push.service');
                    pushService.sendPushToUsers(targetRecipientIds, {
                        title: notifTitle,
                        body: notifBody,
                        url: `/dashboard.html${notifLink}`,
                        tag: `wp-chan-${channel_id || 'direct'}`
                    }, currentUserId).catch(() => {});
                } catch (pushErr) {
                    // Ignore push error in background
                }
            }
        } catch (notifErr) {
            console.warn('⚠️ Lỗi gửi thông báo tin nhắn:', notifErr.message);
        }

        // 4. Bắn tín hiệu tin nhắn qua SSE tới ĐÚNG client để cập nhật huy hiệu Zalo và giao diện chat tức thì
        if (targetRecipientIds.length > 0) {
            try {
                const notificationService = require('../services/notification.service');
                notificationService.broadcastToUsers(targetRecipientIds, 'workplace_message', {
                    message: newMsg,
                    channel_id: channel_id ? parseInt(channel_id, 10) : null,
                    direct_user_id: direct_user_id ? parseInt(direct_user_id, 10) : null,
                    sender_id: currentUserId,
                    sender_company_code: currentMeta.code,
                    sender_name: senderName
                });
            } catch (sseErr) {}
        }

        // 5. Nếu đây là Nhóm Liên Công Ty trên HQ -> bắn thông báo & SSE thời gian thực sang các Công ty Con tham gia nhóm
        if (!holdingWp.isSubsidiaryInstance() && channel_id && isCrossCompanyChan) {
            holdingWp.notifySubsidiaryMembers(pool, {
                hqChannelId: parseInt(channel_id, 10),
                channelName: chanNameForNotify,
                message: newMsg,
                excludeCompanyCode: 'HQ',
                excludeUserId: currentUserId,
                eventType: 'MESSAGE'
            }).catch(() => {});
        }

        res.json({ success: true, data: newMsg, message: 'Gửi tin nhắn thành công!' });
        bumpConversationVersion(channel_id, direct_user_id, currentUserId);
    } catch (err) {
        console.error('Lỗi POST /api/workplace/messages:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 7. POST /api/workplace/messages/:id/reactions
 * Thả cảm xúc biểu cảm (👍, ❤️, 🔥, 👏, 🎉)
 */
router.post('/messages/:id/reactions', async (req, res) => {
    try {
        const { id } = req.params;
        const { emoji } = req.body;
        const currentUserId = req.user ? req.user.id : null;
        const currentUserName = req.user ? (req.user.full_name || req.user.username) : 'Nhân Viên';
        const currentMeta = holdingWp.getCurrentCompanyMeta();

        if (!emoji) return res.status(400).json({ success: false, error: 'Thiếu emoji cảm xúc!' });

        // Nếu Công ty Con thả cảm xúc trên tin nhắn của Nhóm Liên Công Ty -> chuyển tiếp về HQ
        if (holdingWp.isFederatedMsgId(id)) {
            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), `/api/holding/internal/workplace/messages/${holdingWp.toHqMsgId(id)}/reactions`, {
                method: 'POST',
                body: {
                    emoji,
                    company_code: currentMeta.code,
                    user_id: currentUserId,
                    full_name: currentUserName,
                    is_admin: req.user && Boolean(req.user && req.user.is_holding_admin)
                }
            });
            return res.status(resp.ok ? 200 : resp.status).json(resp.data || { success: resp.ok });
        }

        const msgRes = await pool.query("SELECT reactions, channel_id, recipient_id, sender_id FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn' });

        let reactions = msgRes.rows[0].reactions || {};
        if (typeof reactions === 'string') {
            try { reactions = JSON.parse(reactions); } catch(e) { reactions = {}; }
        }

        let userList = reactions[emoji] || [];
        const existingIdx = userList.findIndex(u => {
            if (typeof u === 'object' && u !== null) {
                return String(u.company_code || 'HQ').toUpperCase() === currentMeta.code && Number(u.id) === Number(currentUserId);
            }
            return currentMeta.code === 'HQ' && Number(u) === Number(currentUserId);
        });

        if (existingIdx !== -1) {
            // Đã thả -> Gỡ cảm xúc (Toggle)
            userList.splice(existingIdx, 1);
            if (userList.length === 0) delete reactions[emoji];
            else reactions[emoji] = userList;
        } else {
            // Thêm cảm xúc mới
            userList.push({ id: currentUserId, company_code: currentMeta.code, name: currentUserName });
            reactions[emoji] = userList;
        }

        await pool.query("UPDATE workplace_messages SET reactions = $1, updated_at = NOW() WHERE id = $2", [JSON.stringify(reactions), id]);
        bumpConversationVersion(msgRes.rows[0].channel_id, msgRes.rows[0].recipient_id, msgRes.rows[0].sender_id);
        res.json({ success: true, reactions });
    } catch (err) {
        console.error('Lỗi reaction:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 8. PUT /api/workplace/messages/:id/pin
 * Ghim / Gỡ ghim thông báo (Chỉ Ban Giám Đốc & Admin)
 */
router.put('/messages/:id/pin', async (req, res) => {
    try {
        if (!req.user || !Boolean(req.user && req.user.is_holding_admin)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc hoặc Quản trị viên mới được ghim thông báo!' });
        }

        const { id } = req.params;
        if (holdingWp.isFederatedMsgId(id)) {
            const currentMeta = holdingWp.getCurrentCompanyMeta();
            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), `/api/holding/internal/workplace/messages/${holdingWp.toHqMsgId(id)}/pin`, {
                method: 'PUT',
                body: { company_code: currentMeta.code, user_id: req.user.id, is_admin: true }
            });
            return res.status(resp.ok ? 200 : resp.status).json(resp.data || { success: resp.ok });
        }

        const msgRes = await pool.query("SELECT channel_id, is_pinned FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn' });

        const currentPinned = msgRes.rows[0].is_pinned;
        const newPinned = !currentPinned;

        if (newPinned && msgRes.rows[0].channel_id) {
            await pool.query("UPDATE workplace_messages SET is_pinned = FALSE WHERE channel_id = $1", [msgRes.rows[0].channel_id]);
        }

        await pool.query("UPDATE workplace_messages SET is_pinned = $1 WHERE id = $2", [newPinned, id]);
        bumpConversationVersion(msgRes.rows[0].channel_id, null, null);
        res.json({ success: true, is_pinned: newPinned, message: newPinned ? 'Đã ghim thông báo lên đầu kênh!' : 'Đã gỡ ghim thông báo!' });
    } catch (err) {
        console.error('Lỗi pin:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 9. PUT /api/workplace/messages/:id
 * Chỉnh sửa nội dung tin nhắn trong vòng 15 phút (Chính chủ hoặc Quản trị viên)
 */
router.put('/messages/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { content } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ success: false, error: 'Nội dung tin nhắn không được để trống!' });
        }

        if (holdingWp.isFederatedMsgId(id)) {
            const currentMeta = holdingWp.getCurrentCompanyMeta();
            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), `/api/holding/internal/workplace/messages/${holdingWp.toHqMsgId(id)}`, {
                method: 'PUT',
                body: {
                    content,
                    company_code: currentMeta.code,
                    user_id: req.user?.id || 0,
                    is_admin: req.user && Boolean(req.user && req.user.is_holding_admin)
                }
            });
            if (resp.ok && resp.data?.data) resp.data.data = holdingWp.offsetMessageForSub(resp.data.data, 'app.sungo.vn');
            return res.status(resp.ok ? 200 : resp.status).json(resp.data || { success: resp.ok });
        }

        const msgRes = await pool.query("SELECT id, sender_id, sender_company_code, channel_id, recipient_id, created_at, is_recalled FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });

        const msg = msgRes.rows[0];
        if (msg.is_recalled) {
            return res.status(400).json({ success: false, error: 'Không thể sửa tin nhắn đã thu hồi!' });
        }

        const currentMeta = holdingWp.getCurrentCompanyMeta();
        const isOwner = req.user && String(msg.sender_company_code || currentMeta.code).toUpperCase() === currentMeta.code && req.user.id === msg.sender_id;
        const isAdmin = req.user && Boolean(req.user && req.user.is_holding_admin);

        if (!isOwner && !isAdmin) {
            return res.status(403).json({ success: false, error: 'Bạn chỉ có thể chỉnh sửa tin nhắn do chính mình gửi!' });
        }

        // Kiểm tra thời hạn 15 phút đối với nhân viên thường
        if (!isAdmin) {
            const msgTime = new Date(normalizeCreatedAt(msg.created_at)).getTime();
            const now = Date.now();
            const elapsedMinutes = (now - msgTime) / (60 * 1000);
            if (elapsedMinutes > 15) {
                return res.status(403).json({
                    success: false,
                    error: '⛔ Đã quá 15 phút kể từ lúc gửi! Tin nhắn đã bị khóa và không thể chỉnh sửa để bảo đảm tính minh bạch trong trao đổi công việc nội bộ.'
                });
            }
        }

        const cleanContent = content.trim();
        const updateRes = await pool.query(`
            UPDATE workplace_messages 
            SET content = $1, is_edited = TRUE, updated_at = NOW()
            WHERE id = $2
            RETURNING *
        `, [cleanContent, id]);

        bumpConversationVersion(msg.channel_id, msg.recipient_id, msg.sender_id);
        res.json({ success: true, data: normalizeMessage(updateRes.rows[0]), message: 'Đã chỉnh sửa tin nhắn thành công!' });
    } catch (err) {
        console.error('Lỗi PUT /api/workplace/messages/:id:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 10. DELETE /api/workplace/messages/:id
 * Thu hồi tin nhắn trong vòng 15 phút (Chính chủ hoặc Quản trị viên)
 */
router.delete('/messages/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (holdingWp.isFederatedMsgId(id)) {
            const currentMeta = holdingWp.getCurrentCompanyMeta();
            const resp = await holdingWp.fetchInternal(holdingWp.getHqInternalUrl(), `/api/holding/internal/workplace/messages/${holdingWp.toHqMsgId(id)}`, {
                method: 'DELETE',
                body: {
                    company_code: currentMeta.code,
                    user_id: req.user?.id || 0,
                    is_admin: req.user && Boolean(req.user && req.user.is_holding_admin)
                }
            });
            return res.status(resp.ok ? 200 : resp.status).json(resp.data || { success: resp.ok });
        }

        const msgRes = await pool.query("SELECT id, sender_id, sender_company_code, channel_id, recipient_id, created_at, is_recalled FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });

        const msg = msgRes.rows[0];
        const currentMeta = holdingWp.getCurrentCompanyMeta();
        const isOwner = req.user && String(msg.sender_company_code || currentMeta.code).toUpperCase() === currentMeta.code && req.user.id === msg.sender_id;
        const isAdmin = req.user && Boolean(req.user && req.user.is_holding_admin);

        if (!isOwner && !isAdmin) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền thu hồi tin nhắn của người khác!' });
        }

        // Kiểm tra thời hạn 15 phút đối với nhân viên thường
        if (!isAdmin) {
            const msgTime = new Date(normalizeCreatedAt(msg.created_at)).getTime();
            const now = Date.now();
            const elapsedMinutes = (now - msgTime) / (60 * 1000);
            if (elapsedMinutes > 15) {
                return res.status(403).json({
                    success: false,
                    error: '⛔ Đã quá 15 phút kể từ lúc gửi! Tin nhắn đã bị khóa vĩnh viễn để bảo đảm tính minh bạch trong trao đổi công việc nội bộ.'
                });
            }
        }

        // Thực hiện thu hồi: cập nhật is_recalled = TRUE, dọn attachments và cập nhật content
        await pool.query(`
            UPDATE workplace_messages 
            SET is_recalled = TRUE, 
                content = 'Tin nhắn đã được thu hồi', 
                attachments = '[]'::jsonb,
                updated_at = NOW() 
            WHERE id = $1
        `, [id]);

        bumpConversationVersion(msg.channel_id, msg.recipient_id, msg.sender_id);
        res.json({ success: true, message: 'Đã thu hồi tin nhắn thành công!' });
    } catch (err) {
        console.error('Lỗi delete message:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 11. GET /api/workplace/push-config
 * Lấy VAPID public key để kích hoạt Service Worker Web Push
 */
router.get('/push-config', (req, res) => {
    try {
        const pushService = require('../services/push.service');
        res.json({
            success: true,
            publicKey: pushService.getPublicKey()
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * 12. POST /api/workplace/push-subscription
 * Đăng ký thiết bị nhận thông báo ngầm từ PWA (Bắt buộc đã đăng nhập)
 */
router.post('/push-subscription', async (req, res) => {
    try {
        const { subscription, user_agent } = req.body;
        const currentUserId = req.user ? req.user.id : null;
        if (!currentUserId) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập! Không được phép đăng ký nhận thông báo.' });
        }
        const isAdmin = req.user && Boolean(req.user && req.user.is_holding_admin);
        const customMods = (req.user && Array.isArray(req.user.custom_modules)) ? req.user.custom_modules : [];
        if (!isAdmin && customMods.includes('workplace:NONE')) {
            return res.status(403).json({ success: false, error: 'Tài khoản không có quyền nhận thông báo Workplace!' });
        }

        if (!subscription || !subscription.endpoint) {
            return res.status(400).json({ success: false, error: 'Thiếu thông tin subscription!' });
        }

        const pushService = require('../services/push.service');
        const saved = await pushService.saveSubscription(currentUserId, subscription, user_agent);

        res.json({ success: true, data: saved, message: 'Đã đăng ký nhận thông báo chạy ngầm thành công!' });
    } catch (e) {
        console.error('Lỗi lưu push subscription:', e.message);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * 12.0. POST /api/workplace/push-unsubscribe
 * Hủy đăng ký Web Push khi đăng xuất hoặc khi ở màn hình đăng nhập (/index.html)
 */
router.post('/push-unsubscribe', async (req, res) => {
    try {
        const { endpoint } = req.body || {};
        const currentUserId = req.user ? req.user.id : null;
        const pushService = require('../services/push.service');
        await pushService.removeSubscription(endpoint, currentUserId);
        res.json({ success: true, message: 'Đã hủy đăng ký thông báo đẩy thành công!' });
    } catch (e) {
        res.json({ success: true });
    }
});

/**
 * 12.1. POST /api/workplace/voip-token
 * Lưu VoIP Device Token từ iOS Native CallKit & PushKit
 */
router.post('/voip-token', async (req, res) => {
    try {
        const { token, platform, environment, bundle_id } = req.body;
        const currentUserId = req.user ? req.user.id : null;
        if (!currentUserId) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        if (!token) {
            return res.status(400).json({ success: false, error: 'Thiếu thông tin VoIP token!' });
        }

        const pushService = require('../services/push.service');
        const saved = await pushService.saveVoipToken(
            currentUserId,
            token,
            platform || 'ios',
            environment || 'production',
            bundle_id || 'vn.sungo.erp'
        );

        res.json({ success: true, data: saved, message: 'Đã lưu VoIP token cho Apple CallKit thành công!' });
    } catch (e) {
        console.error('Lỗi lưu voip token:', e.message);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/voip-token/unregister', async (req, res) => {
    try {
        const { token } = req.body || {};
        const currentUserId = req.user ? req.user.id : null;
        const pushService = require('../services/push.service');
        await pushService.removeVoipToken(token || null, token ? null : currentUserId);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * 13. POST /api/workplace/avatar
 * Cập nhật ảnh đại diện (Avatar) của người dùng nội bộ
 * Hỗ trợ nhận trực tiếp file upload hoặc đường dẫn avatar_url (preset / link ngoài)
 */
router.post('/avatar', uploadAvatar.single('avatar'), async (req, res) => {
    try {
        let currentUserId = req.user ? req.user.id : null;
        let currentUsername = req.user ? req.user.username : null;
        if (!currentUserId && !currentUsername) {
            return res.status(401).json({ success: false, error: 'Chưa xác thực người dùng!' });
        }

        if (pool && typeof pool.query === 'function' && (!currentUserId || isNaN(parseInt(currentUserId, 10))) && currentUsername) {
            const uRes = await pool.query("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [currentUsername]);
            if (uRes.rows.length > 0) currentUserId = uRes.rows[0].id;
        }

        let avatarUrl = req.body.avatar_url ? String(req.body.avatar_url).trim() : null;

        if (req.file) {
            const googleDriveService = require('../services/googleDrive.service');
            const uploadRes = await googleDriveService.uploadFile({
                buffer: req.file.buffer,
                originalname: req.file.originalname || `avatar_user_${currentUserId || 'me'}.jpg`,
                mimetype: req.file.mimetype || 'image/jpeg',
                subfolder: 'avatars'
            });
            avatarUrl = uploadRes.url;
        }

        if (!avatarUrl) {
            return res.status(400).json({ success: false, error: 'Vui lòng cung cấp link ảnh hoặc tải lên file ảnh đại diện!' });
        }

        if (pool && typeof pool.query === 'function') {
            if (currentUserId && !isNaN(parseInt(currentUserId, 10))) {
                await pool.query("UPDATE users SET avatar_url = $1 WHERE id = $2", [avatarUrl, parseInt(currentUserId, 10)]);
            } else if (currentUsername) {
                await pool.query("UPDATE users SET avatar_url = $1 WHERE LOWER(username) = LOWER($2)", [avatarUrl, currentUsername]);
            }
        }

        // Đồng bộ file fallback users.json nếu có
        try {
            const fs = require('fs');
            const path = require('path');
            const usersFile = path.join(__dirname, '../data/users.json');
            if (fs.existsSync(usersFile)) {
                const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
                const idx = fileUsers.findIndex(u => (currentUserId && u.id === currentUserId) || (currentUsername && (u.username || '').toLowerCase() === currentUsername.toLowerCase()));
                if (idx !== -1) {
                    fileUsers[idx].avatar_url = avatarUrl;
                    fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
                }
            }
        } catch(e) {}

        // Xóa cache messages để cập nhật avatar người gửi mới
        messagesCache.clear();

        // Gửi broadcast SSE để cập nhật avatar thời gian thực trên các máy khác
        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'user_avatar_updated', {
                user_id: currentUserId,
                avatar_url: avatarUrl
            });
        } catch(e) {}

        res.json({
            success: true,
            avatar_url: avatarUrl,
            message: 'Cập nhật ảnh đại diện thành công!'
        });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/avatar:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// BẢO MẬT FILE ĐÍNH KÈM WORKPLACE (KHO RIÊNG TƯ + KIỂM TRA QUYỀN HỘI THOẠI)
// GET /api/workplace/files/:filename
// - Bắt buộc đã đăng nhập ERP (JWT Bearer hoặc cookie sungo_token; chặn ngay tài khoản đã khóa/nghỉ việc).
// - Chat 1-1: chỉ đúng 2 người gửi/nhận mới xem được.
// - Kênh/Nhóm: chỉ thành viên kênh (hoặc kênh PUBLIC/ANNOUNCEMENT / Admin) mới xem được.
// - File mới upload chưa gửi: chỉ người tải lên mới xem được.
// - Hỗ trợ HTTP Range (206) cho tin nhắn thoại / video mượt trên iOS & Android.
// =========================================================================
router.get('/files/:filename', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Vui lòng đăng nhập SUNGO ERP để xem tài liệu nội bộ.' });
        }

        const rawName = String(req.params.filename || '').trim();
        if (!rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('..') || rawName.includes('\0') || rawName.length > 260) {
            return res.status(400).json({ success: false, error: 'Tên tài liệu không hợp lệ.' });
        }

        const db = (pool && pool.hq) ? pool.hq : pool;
        const myId = parseInt(req.user.id, 10);
        const myRole = String(req.user.role || '').toUpperCase().trim();
        const isGlobalAdmin = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'].includes(myRole);

        // 1. Tra metadata file trong bảng workplace_private_files (nếu có)
        let metaRow = null;
        try {
            const mRes = await db.query(
                `SELECT filename, gcs_path, bucket, original_name, mime_type, file_size, uploader_id FROM workplace_private_files WHERE filename = $1 LIMIT 1`,
                [rawName]
            );
            metaRow = mRes.rows[0] || null;
        } catch (_) {}

        // 2. Tra các tin nhắn Workplace đang đính kèm file này để kiểm tra quyền hội thoại
        const msgRes = await db.query(`
            SELECT m.id, m.channel_id, m.sender_id, m.recipient_id, m.attachments,
                   c.type AS channel_type, c.allowed_roles
            FROM workplace_messages m
            LEFT JOIN workplace_channels c ON c.id = m.channel_id
            WHERE m.attachments IS NOT NULL
              AND (m.attachments::text LIKE $1 OR m.attachments::text LIKE $2)
            ORDER BY m.id DESC
            LIMIT 20
        `, [`%/${rawName}%`, `%/${encodeURIComponent(rawName)}%`]);

        let authorized = false;
        let resolvedOriginalName = metaRow?.original_name || rawName;
        let resolvedMime = metaRow?.mime_type || '';

        if (msgRes.rows.length > 0) {
            // Lấy tên gốc và mime từ attachments nếu metadata chưa có
            for (const row of msgRes.rows) {
                const atts = Array.isArray(row.attachments) ? row.attachments : [];
                const hit = atts.find(a => a && typeof a.url === 'string' && (a.url.includes('/' + rawName) || a.url.includes('/' + encodeURIComponent(rawName))));
                if (hit) {
                    if (!metaRow?.original_name && hit.name) resolvedOriginalName = hit.name;
                    if (!resolvedMime && hit.type) resolvedMime = hit.type;
                }
            }

            // Chỉ cần người dùng có quyền xem ít nhất 1 cuộc hội thoại chứa file này
            for (const row of msgRes.rows) {
                if (!row.channel_id) {
                    // Chat 1-1: TUYỆT ĐỐI chỉ người gửi hoặc người nhận
                    if (parseInt(row.sender_id, 10) === myId || parseInt(row.recipient_id, 10) === myId) {
                        authorized = true;
                        break;
                    }
                } else {
                    // Kênh / Nhóm
                    if (isGlobalAdmin) {
                        authorized = true;
                        break;
                    }
                    const chType = String(row.channel_type || '').toUpperCase();
                    if (chType === 'PUBLIC' || chType === 'ANNOUNCEMENT') {
                        authorized = true;
                        break;
                    }
                    if (parseInt(row.sender_id, 10) === myId) {
                        authorized = true;
                        break;
                    }
                    // Kiểm tra thành viên đích danh
                    const memRes = await db.query(
                        `SELECT 1 FROM workplace_channel_members WHERE channel_id = $1 AND user_id = $2 LIMIT 1`,
                        [row.channel_id, myId]
                    ).catch(() => ({ rows: [] }));
                    if (memRes.rows.length > 0) {
                        authorized = true;
                        break;
                    }
                    // Kiểm tra nhóm liên công ty
                    const crossRes = await db.query(
                        `SELECT 1 FROM workplace_cross_company_members WHERE channel_id = $1 AND user_id = $2 LIMIT 1`,
                        [row.channel_id, myId]
                    ).catch(() => ({ rows: [] }));
                    if (crossRes.rows.length > 0) {
                        authorized = true;
                        break;
                    }
                    // Kiểm tra allowed_roles của kênh
                    const roles = Array.isArray(row.allowed_roles) ? row.allowed_roles : [];
                    if (roles.some(r => String(r || '').toUpperCase() === myRole || r === '*')) {
                        authorized = true;
                        break;
                    }
                }
            }
        } else if (metaRow) {
            // File vừa upload đang chờ bấm gửi trong stagedAttachments -> chỉ người upload xem được
            if (parseInt(metaRow.uploader_id, 10) === myId || isGlobalAdmin) {
                authorized = true;
            }
        }

        if (!authorized) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền truy cập tài liệu nội bộ này.' });
        }

        // 3. Tìm file vật lý trên GCS Private Bucket (fallback Public Bucket hoặc Local nếu file cũ chưa chuyển)
        const googleDriveService = require('../services/googleDrive.service');
        const gcsPath = metaRow?.gcs_path || `workplace/${rawName}`;
        let gcsFile = null;
        let gcsMeta = null;

        const tryBuckets = [];
        if (metaRow?.bucket && googleDriveService.gcs) {
            tryBuckets.push(googleDriveService.gcs.bucket(metaRow.bucket).file(gcsPath));
        }
        const privF = googleDriveService.getPrivateFile(gcsPath);
        if (privF && (!metaRow?.bucket || metaRow.bucket !== googleDriveService.gcsPrivateBucketName)) {
            tryBuckets.push(privF);
        }
        const pubF = googleDriveService.getPublicFile(gcsPath);
        if (pubF) tryBuckets.push(pubF);

        for (const candidate of tryBuckets) {
            try {
                const [exists] = await candidate.exists();
                if (exists) {
                    gcsFile = candidate;
                    const [m] = await candidate.getMetadata();
                    gcsMeta = m;
                    break;
                }
            } catch (_) {}
        }

        if (!gcsFile) {
            // Fallback local disk nếu từng lưu cục bộ
            const fs = require('fs');
            const path = require('path');
            const localPath = path.resolve(__dirname, '../public/uploads/workplace', rawName);
            const rootDir = path.resolve(__dirname, '../public/uploads/workplace');
            if (localPath.startsWith(rootDir) && fs.existsSync(localPath)) {
                res.setHeader('Cache-Control', 'private, max-age=3600');
                res.setHeader('X-Content-Type-Options', 'nosniff');
                return res.sendFile(localPath);
            }
            return res.status(404).json({ success: false, error: 'Không tìm thấy tài liệu.' });
        }

        const totalSize = Number(gcsMeta?.size || metaRow?.file_size || 0);
        const contentType = resolvedMime || gcsMeta?.contentType || 'application/octet-stream';
        const isDownload = req.query.download === '1' || req.query.download === 'true';
        const safeAsciiName = String(resolvedOriginalName || rawName).replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
        const encodedUtf8Name = encodeURIComponent(String(resolvedOriginalName || rawName));

        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'private, max-age=3600, no-transform');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader(
            'Content-Disposition',
            `${isDownload ? 'attachment' : 'inline'}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedUtf8Name}`
        );

        const rangeHeader = req.headers.range;
        if (rangeHeader && totalSize > 0) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
            if (match) {
                const start = match[1] ? parseInt(match[1], 10) : 0;
                const end = match[2] ? Math.min(parseInt(match[2], 10), totalSize - 1) : (totalSize - 1);
                if (start >= 0 && end >= start && start < totalSize) {
                    res.status(206);
                    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
                    res.setHeader('Content-Length', String(end - start + 1));
                    const rStream = gcsFile.createReadStream({ start, end });
                    rStream.on('error', (err) => {
                        console.error('[Workplace File Range Stream Error]:', err.message);
                        if (!res.headersSent) res.status(500).end();
                        else res.end();
                    });
                    return rStream.pipe(res);
                }
            }
        }

        if (totalSize > 0) res.setHeader('Content-Length', String(totalSize));
        const readStream = gcsFile.createReadStream();
        readStream.on('error', (err) => {
            console.error('[Workplace File Stream Error]:', err.message);
            if (!res.headersSent) res.status(500).end();
            else res.end();
        });
        return readStream.pipe(res);
    } catch (err) {
        console.error('[Workplace] GET /files/:filename error:', err.message);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'Lỗi tải tài liệu bảo mật.' });
    }
});

module.exports = router;
// Cho phép Zalo CRM làm mới bộ nhớ đệm tin nhắn khi đăng bài vào Workplace
module.exports.bumpConversationVersion = bumpConversationVersion;
