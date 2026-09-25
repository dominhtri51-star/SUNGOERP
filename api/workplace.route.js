const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const multer = require('multer');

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

            // Tự động thêm các nhân viên Sale và Kho vào nhóm phối hợp mẫu nếu có
            const sampleGroupRes = await pool.query("SELECT id FROM workplace_channels WHERE slug = 'sale-kho-van-gap' LIMIT 1");
            if (sampleGroupRes.rows.length > 0) {
                const groupId = sampleGroupRes.rows[0].id;
                // Thêm admin và các tài khoản sale, kho vào nhóm
                await pool.query(`
                    INSERT INTO workplace_channel_members (channel_id, user_id)
                    SELECT $1, u.id FROM users u 
                    WHERE u.role IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALE_ADMIN', 'SALES', 'NHAN_VIEN_KHO', 'WAREHOUSE')
                      AND NOT EXISTS (SELECT 1 FROM workplace_channel_members m WHERE m.channel_id = $1 AND m.user_id = u.id)
                `, [groupId]);
            }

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

// Helper chuẩn hóa định dạng thời gian ISO 8601 UTC kết thúc bằng Z
// Do CSDL Postgres lưu kiểu TIMESTAMP WITHOUT TIME ZONE (được đánh giá theo UTC),
// và pg typeParser(1114) trả về chuỗi nguyên thủy dạng 'YYYY-MM-DD HH:mm:ss.ffffff' không có múi giờ,
// ta cần đảm bảo chuỗi luôn có định dạng chuẩn ISO UTC để các trình duyệt & Node.js
// chuyển đổi chính xác sang múi giờ Việt Nam (Asia/Ho_Chi_Minh - GMT+7).
function normalizeCreatedAt(val) {
    if (!val) return val;
    if (val instanceof Date) return val.toISOString();
    let s = String(val).trim();
    if (!s) return s;
    if (s.includes(' ') && !s.includes('T')) s = s.replace(' ', 'T');
    if (!s.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(s)) s += 'Z';
    return s;
}

function normalizeMessage(m) {
    if (!m) return m;
    if (m.created_at) m.created_at = normalizeCreatedAt(m.created_at);
    if (m.updated_at) m.updated_at = normalizeCreatedAt(m.updated_at);
    return m;
}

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
        const isAdmin = req.user && isLeaderOrAdmin(req.user.role);

        // 1. Lấy danh sách kênh công khai + nhóm được phân công
        let channelQuery = `
            SELECT c.*, 
                   (SELECT COUNT(*) FROM workplace_messages m WHERE m.channel_id = c.id) as total_messages,
                   (SELECT m.content FROM workplace_messages m WHERE m.channel_id = c.id ORDER BY m.id DESC LIMIT 1) as last_message,
                   (SELECT m.sender_name FROM workplace_messages m WHERE m.channel_id = c.id ORDER BY m.id DESC LIMIT 1) as last_sender_name,
                   (SELECT m.message_type FROM workplace_messages m WHERE m.channel_id = c.id ORDER BY m.id DESC LIMIT 1) as last_message_type,
                   (SELECT m.created_at FROM workplace_messages m WHERE m.channel_id = c.id ORDER BY m.id DESC LIMIT 1) as last_activity,
                   (SELECT COUNT(*) FROM workplace_channel_members cm WHERE cm.channel_id = c.id) as member_count,
                   EXISTS(SELECT 1 FROM workplace_channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $1) as is_member,
                   (
                       SELECT COUNT(*) 
                       FROM workplace_messages m 
                       WHERE m.channel_id = c.id 
                         AND m.sender_id != $1
                         AND m.id > COALESCE(
                             (SELECT last_read_message_id FROM workplace_read_receipts r 
                              WHERE r.user_id = $1 AND r.conversation_type = 'CHANNEL' AND r.target_id = c.id), 
                             0
                         )
                   ) as unread_count
            FROM workplace_channels c
            WHERE $2 = TRUE -- Admin luôn xem được tất cả các kênh để quản lý
               OR (SELECT COUNT(*) FROM workplace_channel_members cm WHERE cm.channel_id = c.id) = 0 -- Mở cho toàn công ty nếu chưa giới hạn thành viên
               OR EXISTS(SELECT 1 FROM workplace_channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $1) -- Hoặc user là thành viên được chỉ định
            ORDER BY 
               CASE WHEN c.type = 'ANNOUNCEMENT' THEN 1 WHEN c.type = 'PUBLIC' THEN 2 ELSE 3 END,
               c.id ASC
        `;

        const channelsRes = await pool.query(channelQuery, [currentUserId, isAdmin]);

        // 2. Lấy danh bạ người dùng để chat 1-1 (loại bỏ chính mình)
        // Kèm theo tin nhắn gần nhất, người gửi, loại tin nhắn và số tin chưa đọc phong cách Zalo
        const usersRes = await pool.query(`
            SELECT u.id, u.username, u.full_name, u.role, u.emp_id, u.avatar_url,
                   COALESCE(e.position, u.role) as position,
                   COALESCE(e.department_role, '') as department,
                   COALESCE(e.phone, '') as phone,
                   (
                       SELECT m.content FROM workplace_messages m
                       WHERE m.channel_id IS NULL 
                         AND ((m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1))
                       ORDER BY m.id DESC LIMIT 1
                   ) as last_message,
                   (
                       SELECT m.sender_name FROM workplace_messages m
                       WHERE m.channel_id IS NULL 
                         AND ((m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1))
                       ORDER BY m.id DESC LIMIT 1
                   ) as last_sender_name,
                   (
                       SELECT m.message_type FROM workplace_messages m
                       WHERE m.channel_id IS NULL 
                         AND ((m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1))
                       ORDER BY m.id DESC LIMIT 1
                   ) as last_message_type,
                   (
                       SELECT m.created_at FROM workplace_messages m
                       WHERE m.channel_id IS NULL 
                         AND ((m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1))
                       ORDER BY m.id DESC LIMIT 1
                   ) as last_activity,
                   (
                       SELECT COUNT(*) FROM workplace_messages m
                       WHERE m.channel_id IS NULL 
                         AND m.sender_id = u.id 
                         AND m.recipient_id = $1
                         AND m.id > COALESCE(
                             (SELECT last_read_message_id FROM workplace_read_receipts r 
                              WHERE r.user_id = $1 AND r.conversation_type = 'DIRECT' AND r.target_id = u.id),
                             0
                         )
                   ) as unread_count
            FROM users u
            LEFT JOIN employees e ON UPPER(e.emp_code) = UPPER(u.emp_id)
            WHERE u.id != $1
            ORDER BY 
               COALESCE((
                   SELECT COUNT(*) FROM workplace_messages m
                   WHERE m.channel_id IS NULL 
                     AND m.sender_id = u.id 
                     AND m.recipient_id = $1
                     AND m.id > COALESCE((SELECT last_read_message_id FROM workplace_read_receipts r WHERE r.user_id = $1 AND r.conversation_type = 'DIRECT' AND r.target_id = u.id), 0)
               ), 0) DESC,
               COALESCE((
                   SELECT m.created_at FROM workplace_messages m
                   WHERE m.channel_id IS NULL 
                     AND ((m.sender_id = $1 AND m.recipient_id = u.id) OR (m.sender_id = u.id AND m.recipient_id = $1))
                   ORDER BY m.id DESC LIMIT 1
               ), '1970-01-01'::timestamp) DESC,
               u.full_name ASC
        `, [currentUserId]);

        const normalizedChannels = channelsRes.rows.map(c => {
            if (c.last_activity) c.last_activity = normalizeCreatedAt(c.last_activity);
            c.unread_count = parseInt(c.unread_count, 10) || 0;
            return c;
        });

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
                is_admin: isAdmin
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

            const chanRes = await pool.query("SELECT id, name FROM workplace_channels WHERE id = $1", [chanId]);
            if (chanRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Kênh không tồn tại!' });
            channelName = chanRes.rows[0].name;

            // Lấy danh sách thành viên kênh (loại trừ chính mình)
            const memRes = await pool.query(
                "SELECT user_id FROM workplace_channel_members WHERE channel_id = $1 AND user_id != $2",
                [chanId, caller.id]
            );
            if (memRes.rows.length > 0) {
                targetUserIds = memRes.rows.map(r => r.user_id);
            } else {
                // Kênh mở cho toàn công ty: gửi cho tất cả users trừ caller
                const allUsers = await pool.query("SELECT id FROM users WHERE id != $1 AND is_active = TRUE", [caller.id]);
                targetUserIds = allUsers.rows.map(r => r.id);
            }

            await pool.query(`
                INSERT INTO workplace_calls (call_id, channel_id, caller_id, call_type, status)
                VALUES ($1, $2, $3, 'GROUP', 'RINGING')
            `, [callId, chanId, caller.id]);
        }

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
                is_call: true,
                call_id: callId,
                caller_id: caller.id,
                caller_name: callerDisplayName,
                call_type: callType,
                channel_id: channel_id || null,
                channel_name: channelName || null
            }, caller.id).catch(err => {
                console.warn('⚠️ Lỗi gửi Web Push cuộc gọi:', err.message);
            });

            // Gửi Apple VoIP Push để kích hoạt màn hình reo chuông CallKit trên iPhone (kể cả khi tắt máy/app)
            if (typeof pushService.sendVoipPushToUsers === 'function') {
                pushService.sendVoipPushToUsers(targetUserIds, {
                    call_id: callId,
                    caller_id: caller.id,
                    caller_name: callerDisplayName,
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

        // Bắn tín hiệu lại cho caller_id
        const notificationService = require('../services/notification.service');
        const targetIds = caller_id ? [parseInt(caller_id, 10)] : null;

        notificationService.broadcastToUsers(targetIds, 'call_signal', {
            signal_type: 'CALL_RESPONDED',
            call_id,
            action: safeAction,
            respondent_id: user.id,
            respondent_name: user.full_name || user.username
        });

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

        // Cập nhật Push Notification: Thay thế thông báo reo chuông thành "Cuộc gọi nhỡ" nếu người gọi dập máy trước khi nghe
        try {
            if (duration === 0 && callRes.rows.length > 0) {
                const call = callRes.rows[0];
                if (call.caller_id === user.id) {
                    const pushService = require('../services/push.service');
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
                            is_missed_call: true
                        }, user.id).catch(() => {});
                    }
                }
            }
        } catch (missedErr) {
            console.warn('⚠️ Lỗi gửi Web Push cuộc gọi nhỡ:', missedErr.message);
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
 * 2. POST /api/workplace/channels (Tạo nhóm mới theo phân công - Dành cho Quản trị viên)
 */
router.post('/channels', async (req, res) => {
    try {
        if (!req.user || !isLeaderOrAdmin(req.user.role)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc hoặc Quản trị viên mới được tạo nhóm làm việc mới!' });
        }

        const { name, description, icon, type = 'GROUP', member_ids = [] } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ success: false, error: 'Tên nhóm làm việc không được để trống!' });
        }

        // Tạo slug từ name
        const slug = name.trim().toLowerCase()
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-") + '-' + Math.floor(Math.random() * 1000);

        const result = await pool.query(`
            INSERT INTO workplace_channels (name, slug, description, icon, type, is_announcement_only, created_by)
            VALUES ($1, $2, $3, $4, $5, FALSE, $6)
            RETURNING *
        `, [name.trim(), slug, description || '', icon || 'fa-users', type || 'GROUP', req.user.id]);

        const newChannel = result.rows[0];

        // Tự động thêm admin người tạo vào nhóm
        let membersToInsert = Array.isArray(member_ids) ? [...member_ids] : [];
        if (!membersToInsert.includes(req.user.id)) {
            membersToInsert.push(req.user.id);
        }

        if (membersToInsert.length > 0) {
            const memberInserts = membersToInsert.map(uid => `(${newChannel.id}, ${parseInt(uid, 10)}, ${req.user.id})`).join(', ');
            await pool.query(`
                INSERT INTO workplace_channel_members (channel_id, user_id, added_by)
                VALUES ${memberInserts}
                ON CONFLICT (channel_id, user_id) DO NOTHING;
            `);
        }

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta();

        res.json({ 
            success: true, 
            data: newChannel, 
            message: `Tạo nhóm "${newChannel.name}" với ${membersToInsert.length} thành viên thành công!` 
        });
    } catch (err) {
        console.error('Lỗi POST /api/workplace/channels:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 3. GET /api/workplace/channels/:id/members (Lấy danh sách thành viên của một kênh / nhóm)
 */
router.get('/channels/:id/members', async (req, res) => {
    try {
        const { id } = req.params;
        const chanRes = await pool.query(`SELECT id, name, slug, icon, type, is_announcement_only FROM workplace_channels WHERE id = $1`, [id]);
        if (chanRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy kênh này!' });
        }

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

        res.json({
            success: true,
            data: {
                channel: chanRes.rows[0],
                member_ids: memberIds,
                users: usersRes.rows
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4. PUT /api/workplace/channels/:id/members (Cập nhật thành viên nhóm - Dành cho Admin)
 */
router.put('/channels/:id/members', async (req, res) => {
    try {
        if (!req.user || !isLeaderOrAdmin(req.user.role)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc hoặc Quản trị viên mới được quản lý thành viên nhóm!' });
        }

        const { id } = req.params;
        const { member_ids } = req.body;

        if (!Array.isArray(member_ids)) {
            return res.status(400).json({ success: false, error: 'Danh sách thành viên không hợp lệ!' });
        }

        // Xóa phân công cũ
        await pool.query(`DELETE FROM workplace_channel_members WHERE channel_id = $1`, [id]);

        // Nếu member_ids có phần tử -> gán thành viên; nếu rỗng -> mở cho toàn công ty
        if (member_ids.length > 0) {
            let finalMembers = [...member_ids];
            if (!finalMembers.includes(req.user.id)) finalMembers.push(req.user.id);

            const memberInserts = finalMembers.map(uid => `(${id}, ${parseInt(uid, 10)}, ${req.user.id})`).join(', ');
            await pool.query(`
                INSERT INTO workplace_channel_members (channel_id, user_id, added_by)
                VALUES ${memberInserts}
                ON CONFLICT (channel_id, user_id) DO NOTHING;
            `);
        }

        if (typeof invalidateChannelMeta === 'function') invalidateChannelMeta(id);

        res.json({ 
            success: true, 
            message: member_ids.length === 0 
                ? 'Đã mở nhóm này cho toàn bộ nhân viên công ty!' 
                : `Đã cập nhật phân công ${member_ids.length} thành viên cho nhóm!` 
        });
    } catch (err) {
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
        hasRestrictions: memberSet.size > 0,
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
        SELECT m.*, u.full_name as sender_full_name, u.avatar_url as sender_avatar_url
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
        const isAdmin = req.user && isLeaderOrAdmin(req.user.role);
        const queryLimit = Math.min(parseInt(limit, 10) || 50, 100);

        const convKey = getConversationKey(channel_id, direct_user_id, currentUserId);
        const now = Date.now();

        // 1. Kiểm tra RAM cache trước nếu không phải cuộn lên xem tin cũ (before_id)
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

        // 2. Kiểm tra phân quyền an toàn với Channel Meta Cache (0 DB queries nếu đã cache)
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
                       u.username as sender_username,
                       u.full_name as sender_full_name,
                       u.avatar_url as sender_avatar_url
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
        const isAdmin = req.user && isLeaderOrAdmin(req.user.role);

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

        // Kiểm tra quyền nếu là kênh chỉ thông báo (Announcement Only)
        if (channel_id) {
            const chanCheck = await pool.query("SELECT is_announcement_only, type, name FROM workplace_channels WHERE id = $1", [channel_id]);
            if (chanCheck.rows.length > 0) {
                const chan = chanCheck.rows[0];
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
                    const hasRestrictions = parseInt(memberCountRes.rows[0].count, 10) > 0;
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

        // Chèn tin nhắn mới (bao gồm reply và message_type)
        const insertRes = await pool.query(`
            INSERT INTO workplace_messages (
                channel_id, sender_id, sender_name, sender_role, 
                recipient_id, content, attachments, priority, is_pinned,
                reply_to_id, reply_to_sender, reply_to_content, message_type
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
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
            cleanMsgType
        ]);

        const newMsg = normalizeMessage(insertRes.rows[0]);
        let senderAvatarUrl = null;
        try {
            const senderRes = await pool.query("SELECT avatar_url FROM users WHERE id = $1", [currentUserId]);
            if (senderRes.rows.length > 0) senderAvatarUrl = senderRes.rows[0].avatar_url || null;
        } catch(e) {}
        newMsg.sender_avatar_url = senderAvatarUrl;

        // Phát thông báo thời gian thực toàn hệ thống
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

            if (channel_id) {
                const chanRes = await pool.query("SELECT name FROM workplace_channels WHERE id = $1", [channel_id]);
                const chanName = chanRes.rows[0] ? chanRes.rows[0].name : 'Kênh chung';
                notifTitle = `💬 [${chanName}] ${senderName}`;
            }

            notificationService.createNotification({
                type: 'MESSAGE',
                title: notifTitle,
                body: notifBody,
                link: notifLink,
                sender_id: currentUserId,
                sender_name: senderName,
                recipient_id: direct_user_id ? parseInt(direct_user_id, 10) : null,
                target_roles: [],
                data: {
                    message_id: newMsg.id,
                    channel_id: channel_id ? parseInt(channel_id, 10) : null,
                    direct_user_id: direct_user_id ? parseInt(direct_user_id, 10) : null
                }
            }).catch(e => console.error('Notification error on message:', e.message));

            // Gửi Web Push Notification chạy ngầm tới điện thoại nếu người nhận tắt màn hình / không mở web
            try {
                const pushService = require('../services/push.service');
                let targetPushUserIds = null;
                if (direct_user_id) {
                    targetPushUserIds = [parseInt(direct_user_id, 10)];
                } else if (channel_id) {
                    const membersRes = await pool.query("SELECT user_id FROM workplace_channel_members WHERE channel_id = $1", [channel_id]);
                    if (membersRes.rows.length > 0) {
                        targetPushUserIds = membersRes.rows.map(r => r.user_id);
                    }
                }
                pushService.sendPushToUsers(targetPushUserIds, {
                    title: notifTitle,
                    body: notifBody,
                    url: `/dashboard.html${notifLink}`,
                    tag: `wp-chan-${channel_id || 'direct'}`
                }, currentUserId).catch(() => {});
            } catch (pushErr) {
                // Ignore push error in background
            }
        } catch (notifErr) {
            console.warn('⚠️ Lỗi gửi thông báo tin nhắn:', notifErr.message);
        }

        // Bắn tín hiệu tin nhắn qua SSE tới các client để cập nhật huy hiệu Zalo và giao diện chat tức thì
        try {
            const notificationService = require('../services/notification.service');
            let targetSSEUserIds = null;
            if (direct_user_id) {
                targetSSEUserIds = [parseInt(direct_user_id, 10)];
            } else if (channel_id) {
                const membersRes = await pool.query("SELECT user_id FROM workplace_channel_members WHERE channel_id = $1", [channel_id]);
                if (membersRes.rows.length > 0) {
                    targetSSEUserIds = membersRes.rows.map(r => r.user_id);
                }
            }
            notificationService.broadcastToUsers(targetSSEUserIds, 'workplace_message', {
                message: newMsg,
                channel_id: channel_id ? parseInt(channel_id, 10) : null,
                direct_user_id: direct_user_id ? parseInt(direct_user_id, 10) : null,
                sender_id: currentUserId,
                sender_name: senderName
            });
        } catch (sseErr) {}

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

        if (!emoji) return res.status(400).json({ success: false, error: 'Thiếu emoji cảm xúc!' });

        const msgRes = await pool.query("SELECT reactions, channel_id, recipient_id, sender_id FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn' });

        let reactions = msgRes.rows[0].reactions || {};
        if (typeof reactions === 'string') {
            try { reactions = JSON.parse(reactions); } catch(e) { reactions = {}; }
        }

        let userList = reactions[emoji] || [];
        const existingIdx = userList.findIndex(u => (typeof u === 'object' ? u.id === currentUserId : u === currentUserId));

        if (existingIdx !== -1) {
            // Đã thả -> Gỡ cảm xúc (Toggle)
            userList.splice(existingIdx, 1);
            if (userList.length === 0) delete reactions[emoji];
            else reactions[emoji] = userList;
        } else {
            // Thêm cảm xúc mới
            userList.push({ id: currentUserId, name: currentUserName });
            reactions[emoji] = userList;
        }

        await pool.query("UPDATE workplace_messages SET reactions = $1 WHERE id = $2", [JSON.stringify(reactions), id]);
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
        if (!req.user || !isLeaderOrAdmin(req.user.role)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc hoặc Quản trị viên mới được ghim thông báo!' });
        }

        const { id } = req.params;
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

        const msgRes = await pool.query("SELECT id, sender_id, channel_id, recipient_id, created_at, is_recalled FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });

        const msg = msgRes.rows[0];
        if (msg.is_recalled) {
            return res.status(400).json({ success: false, error: 'Không thể sửa tin nhắn đã thu hồi!' });
        }

        const isOwner = req.user && req.user.id === msg.sender_id;
        const isAdmin = req.user && isLeaderOrAdmin(req.user.role);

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
        const msgRes = await pool.query("SELECT id, sender_id, channel_id, recipient_id, created_at, is_recalled FROM workplace_messages WHERE id = $1", [id]);
        if (msgRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });

        const msg = msgRes.rows[0];
        const isOwner = req.user && req.user.id === msg.sender_id;
        const isAdmin = req.user && isLeaderOrAdmin(req.user.role);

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
 * Đăng ký thiết bị nhận thông báo ngầm từ PWA
 */
router.post('/push-subscription', async (req, res) => {
    try {
        const { subscription, user_agent } = req.body;
        const currentUserId = req.user ? req.user.id : null;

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
 * 12.1. POST /api/workplace/voip-token
 * Lưu VoIP Device Token từ iOS Native CallKit & PushKit
 */
router.post('/voip-token', async (req, res) => {
    try {
        const { token, platform } = req.body;
        const currentUserId = req.user ? req.user.id : null;

        if (!token) {
            return res.status(400).json({ success: false, error: 'Thiếu thông tin VoIP token!' });
        }

        const pushService = require('../services/push.service');
        const saved = await pushService.saveVoipToken(currentUserId, token, platform || 'ios');

        res.json({ success: true, data: saved, message: 'Đã lưu VoIP token cho Apple CallKit thành công!' });
    } catch (e) {
        console.error('Lỗi lưu voip token:', e.message);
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

module.exports = router;

