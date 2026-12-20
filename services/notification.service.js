const pool = require('../config/database');
const hqPool = pool && pool.hq ? pool.hq : pool;

(async function initNotificationTable() {
    try {
        await hqPool.query(`
            CREATE TABLE IF NOT EXISTS app_notification_reads (
                user_id INTEGER NOT NULL,
                notification_id INTEGER NOT NULL,
                read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE UNIQUE INDEX IF NOT EXISTS uq_app_notif_reads_user_notif ON app_notification_reads (user_id, notification_id);
        `);
    } catch (e) {}
})();

/**
 * Quản lý danh sách kết nối SSE đang hoạt động
 * Map<userId, Set<{ res, role, userId }>>
 */
const activeClients = new Map();

/**
 * Đăng ký client nhận Server-Sent Events (SSE)
 */
function registerSSEClient(user, res) {
    if (!user || !user.id) return;
    const userId = parseInt(user.id, 10);
    const role = String(user.role || '').toUpperCase().trim();
    const customModules = Array.isArray(user.custom_modules) ? user.custom_modules : [];

    const clientObj = { res, role, userId, customModules };

    if (!activeClients.has(userId)) {
        activeClients.set(userId, new Set());
    }
    activeClients.get(userId).add(clientObj);

    // VPS Dedicated 24/7 Mode: Giữ luồng SSE mở liên tục (không tự cắt sau 25 phút như thời Cloud Run)
    // Xóa khi client ngắt kết nối thật sự
    res.on('close', () => {
        const clientSet = activeClients.get(userId);
        if (clientSet) {
            clientSet.delete(clientObj);
            if (clientSet.size === 0) {
                activeClients.delete(userId);
            }
        }
    });
}

// Gửi tín hiệu Heartbeat ping định kỳ 15 giây giữ kết nối sống 24/7 qua Nginx / 4G / Wi-Fi NAT
setInterval(() => {
    for (const [userId, clientSet] of activeClients.entries()) {
        for (const client of clientSet) {
            try {
                client.res.write(': ping\n\n');
            } catch (e) {
                // Dọn socket đã đứt ngầm để giải phóng RAM ngay lập tức
                clientSet.delete(client);
                try { client.res.end(); } catch (_) {}
            }
        }
        if (clientSet.size === 0) {
            activeClients.delete(userId);
        }
    }
}, 15000);

/**
 * Kiểm tra xem một vai trò người dùng có khớp với danh sách vai trò mục tiêu không
 */
function roleMatches(userRole, targetRoles) {
    const uRole = String(userRole || '').toUpperCase().trim();
    // Ban Giám Đốc và Admin luôn có quyền nhận thông báo chung
    if (uRole === 'ADMIN' || uRole === 'SUPER_ADMIN' || uRole === 'GIAM_DOC') {
        return true;
    }
    if (!Array.isArray(targetRoles) || targetRoles.length === 0) {
        return true; // Rỗng nghĩa là phát cho tất cả
    }
    const upperTargets = targetRoles.map(r => String(r).toUpperCase().trim());
    return upperTargets.includes(uRole);
}

/**
 * Kiểm tra quyền truy cập phân hệ của client trước khi bắn thông báo SSE
 */
function isClientAllowedForNotification(clientObj, cleanType, safeData, link) {
    if (!clientObj) return false;
    const uRole = String(clientObj.role || '').toUpperCase().trim();
    if (uRole === 'ADMIN' || uRole === 'SUPER_ADMIN' || uRole === 'GIAM_DOC') {
        return true;
    }
    const mods = Array.isArray(clientObj.customModules) ? clientObj.customModules : [];
    if (link && String(link).startsWith('#')) {
        const targetMod = String(link).replace(/^#/, '').split('?')[0].trim();
        if (targetMod && mods.includes(`${targetMod}:NONE`)) return false;
    }
    if (cleanType === 'MESSAGE') {
        const isFanpage = (safeData && safeData.module === 'fb-fanpage') || String(link || '').startsWith('#fb-fanpage');
        if (isFanpage) {
            if (mods.includes('fb-fanpage:NONE')) return false;
        } else {
            if (mods.includes('workplace:NONE')) return false;
        }
    } else if (cleanType === 'ORDER') {
        if (mods.includes('order-history:NONE') || mods.includes('sale-orders:NONE')) return false;
    } else if (cleanType === 'QUOTATION') {
        if (mods.includes('boq-list:NONE') || mods.includes('sale-boq:NONE') || mods.includes('quote-builder:NONE')) return false;
    }
    return true;
}

/**
 * Tạo và phát sóng thông báo mới
 * @param {Object} opts
 * @param {string} opts.type - 'MESSAGE' | 'ORDER' | 'QUOTATION' | 'SYSTEM'
 * @param {string} opts.title - Tiêu đề ngắn gọn
 * @param {string} opts.body - Nội dung chi tiết
 * @param {string} [opts.link] - Đường link điều hướng (ví dụ: '#workplace', '#order-history?order_id=123')
 * @param {number} [opts.sender_id] - ID người gửi (nếu có)
 * @param {string} [opts.sender_name] - Tên người gửi
 * @param {number} [opts.recipient_id] - ID người nhận đích danh (nếu là thông báo cá nhân)
 * @param {string[]} [opts.target_roles] - Mảng các vai trò được nhận (ví dụ: ['SALE', 'ADMIN'])
 * @param {Object} [opts.data] - Dữ liệu mở rộng (order_id, code, ...)
 */
async function createNotification({
    type,
    title,
    body,
    link = '',
    sender_id = null,
    sender_name = '',
    recipient_id = null,
    target_roles = [],
    target_user_ids = null,
    data = {}
}) {
    try {
        const cleanType = String(type || 'SYSTEM').toUpperCase().trim();
        const activeCtx = pool && typeof pool.getCompanyContext === 'function' ? pool.getCompanyContext() : null;
        let cleanTitle = String(title || 'Thông báo mới').trim();
        const cleanBody = String(body || '').trim();
        const safeRoles = Array.isArray(target_roles) ? target_roles : [];
        const safeData = (typeof data === 'object' && data !== null) ? { ...data } : {};
        if (activeCtx && activeCtx.company && !activeCtx.company.is_hq) {
            const compLabel = activeCtx.company.short_name || activeCtx.code;
            if (!safeData.company_code) safeData.company_code = activeCtx.code;
            if (!safeData.company_short_name) safeData.company_short_name = compLabel;
            if (!cleanTitle.includes(compLabel)) {
                cleanTitle = `[${compLabel}] ${cleanTitle}`;
            }
        }
        const safeTargetUserIds = Array.isArray(target_user_ids) ? target_user_ids.map(Number) : null;

        // 1. Ghi vào CSDL trung tâm HQ (chuông thông báo hợp nhất toàn hệ thống)
        let insertedNotif = null;
        try {
            const insertRes = await hqPool.query(`
                INSERT INTO app_notifications (
                    type, title, body, link, sender_id, sender_name, recipient_id, target_roles, data
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                RETURNING *
            `, [
                cleanType,
                cleanTitle,
                cleanBody,
                link,
                sender_id ? parseInt(sender_id, 10) : null,
                sender_name || '',
                recipient_id ? parseInt(recipient_id, 10) : null,
                JSON.stringify(safeRoles),
                JSON.stringify(safeData)
            ]);
            insertedNotif = insertRes.rows[0];
        } catch (dbErr) {
            console.error('⚠️ [NotificationService] Lỗi insert DB:', dbErr.message);
            insertedNotif = {
                id: Date.now(),
                type: cleanType,
                title: cleanTitle,
                body: cleanBody,
                link,
                sender_id,
                sender_name,
                recipient_id,
                target_roles: safeRoles,
                data: safeData,
                created_at: new Date().toISOString()
            };
        }

        invalidateUnreadCountCache();

        const payload = {
            id: insertedNotif.id,
            type: insertedNotif.type,
            title: insertedNotif.title,
            body: insertedNotif.body,
            link: insertedNotif.link,
            sender_id: insertedNotif.sender_id,
            sender_name: insertedNotif.sender_name,
            recipient_id: insertedNotif.recipient_id,
            data: insertedNotif.data,
            created_at: insertedNotif.created_at,
            is_read: false
        };

        const sseMessage = `event: notification\ndata: ${JSON.stringify(payload)}\n\n`;

        // 2. Phát sóng thời gian thực qua SSE
        for (const [uId, clientSet] of activeClients.entries()) {
            // Không gửi lại thông báo cho chính người tạo sự kiện (trừ khi cố ý)
            if (sender_id && uId === parseInt(sender_id, 10)) {
                continue;
            }

            const sampleClient = clientSet.values().next().value;
            if (!isClientAllowedForNotification(sampleClient, cleanType, safeData, link)) {
                continue;
            }

            // A. Nếu có danh sách người nhận cụ thể (nhóm tham gia hoặc tin nhắn riêng)
            if (Array.isArray(safeTargetUserIds)) {
                if (!safeTargetUserIds.includes(uId)) {
                    continue; // Người này không tham gia nhóm hoặc không phải người nhận -> BỎ QUA
                }
            } 
            // B. Nếu là thông báo đích danh 1 người
            else if (recipient_id) {
                if (uId !== parseInt(recipient_id, 10)) {
                    continue;
                }
            } 
            // C. Nếu là tin nhắn kênh Workplace nhưng không truyền target_user_ids -> chặn phát đại trà
            else if (cleanType === 'MESSAGE' && safeData && safeData.channel_id) {
                continue;
            }
            // D. Nếu là thông báo theo vai trò hoặc toàn công ty
            else {
                if (!sampleClient || !roleMatches(sampleClient.role, safeRoles)) {
                    continue;
                }
            }

            for (const client of clientSet) {
                try {
                    client.res.write(sseMessage);
                } catch (sendErr) {
                    console.warn(`[NotificationService] Lỗi gửi SSE tới user ${uId}:`, sendErr.message);
                }
            }
        }

        return insertedNotif;
    } catch (err) {
        console.error('❌ [NotificationService] Lỗi createNotification:', err.message);
        return null;
    }
}

/**
 * Phát sự kiện SSE tùy chỉnh (ví dụ: cuộc gọi WebRTC 'call_signal', tin nhắn 'workplace_message')
 * tới danh sách người dùng cụ thể hoặc toàn bộ client đang kết nối
 */
function broadcastToUsers(targetUserIds, eventName, data) {
    try {
        // BẢO MẬT: Nếu truyền mảng rỗng [] -> không có người nhận hợp lệ, thoát ngay (TUYỆT ĐỐI không biến thành null để gửi cho toàn hệ thống)
        if (Array.isArray(targetUserIds) && targetUserIds.length === 0) {
            return;
        }
        // Với sự kiện tin nhắn/cuộc gọi Workplace, bắt buộc phải có danh sách người nhận cụ thể
        if ((eventName === 'workplace_message' || eventName === 'call_signal') && !Array.isArray(targetUserIds)) {
            return;
        }

        const payloadStr = JSON.stringify(data || {});
        const sseMessage = `event: ${eventName}\ndata: ${payloadStr}\n\n`;
        const targets = Array.isArray(targetUserIds)
            ? new Set(targetUserIds.map(id => parseInt(id, 10))) 
            : null;

        for (const [uId, clientSet] of activeClients.entries()) {
            if (targets && !targets.has(uId)) {
                continue;
            }
            const sampleClient = clientSet.values().next().value;
            if (sampleClient && sampleClient.role !== 'ADMIN' && sampleClient.role !== 'SUPER_ADMIN' && sampleClient.role !== 'GIAM_DOC') {
                const mods = Array.isArray(sampleClient.customModules) ? sampleClient.customModules : [];
                const isZaloEvent = data && data.source === 'zalo_crm';
                if (isZaloEvent) {
                    if (mods.includes('zalo-crm:NONE')) continue;
                } else if ((eventName === 'workplace_message' || eventName === 'call_signal') && mods.includes('workplace:NONE')) {
                    continue;
                }
                if (eventName === 'fb_fanpage_event' && mods.includes('fb-fanpage:NONE')) {
                    continue;
                }
            }
            for (const client of clientSet) {
                try {
                    client.res.write(sseMessage);
                } catch (e) {
                    // Ignore write error
                }
            }
        }
    } catch (err) {
        console.error('❌ [NotificationService] Lỗi broadcastToUsers:', err.message);
    }
}

/**
 * Điều kiện SQL chuẩn lọc thông báo theo đúng quyền thành viên nhóm & quyền module của từng nhân viên
 */
const NOTIFICATION_PERMISSION_WHERE_SQL = `
    (
        -- 1. Thông báo gửi đích danh cho user này (tin nhắn riêng 1-1)
        (
            n.recipient_id = $1
            AND (
                n.type != 'MESSAGE'
                OR $2 IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC')
                OR NOT EXISTS (
                    SELECT 1 FROM users u_perm
                    WHERE u_perm.id = $1
                      AND COALESCE(u_perm.custom_modules::text, '') LIKE '%"workplace:NONE"%'
                )
            )
        )
        OR (
            n.recipient_id IS NULL AND (
                -- 2A. Tin nhắn nhóm/kênh Workplace: BẮT BUỘC user phải nằm trong danh sách thành viên kênh (workplace_channel_members)
                --     và không bị khóa quyền workplace:NONE
                (
                    n.type = 'MESSAGE'
                    AND (n.data->>'channel_id') IS NOT NULL
                    AND (n.sender_id IS NULL OR n.sender_id != $1)
                    AND (
                        $2 IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC')
                        OR (
                            NOT EXISTS (
                                SELECT 1 FROM users u_perm
                                WHERE u_perm.id = $1
                                  AND COALESCE(u_perm.custom_modules::text, '') LIKE '%"workplace:NONE"%'
                            )
                            AND (
                                EXISTS (
                                    SELECT 1 FROM workplace_channel_members cm
                                    WHERE cm.channel_id = (n.data->>'channel_id')::int AND cm.user_id = $1
                                )
                                OR (
                                    EXISTS (
                                        SELECT 1 FROM workplace_channels ch
                                        WHERE ch.id = (n.data->>'channel_id')::int AND ch.type = 'ANNOUNCEMENT'
                                    )
                                    AND NOT EXISTS (
                                        SELECT 1 FROM workplace_channel_members cm
                                        WHERE cm.channel_id = (n.data->>'channel_id')::int
                                    )
                                )
                            )
                        )
                    )
                )

                -- 2B. Tin nhắn/Bình luận từ Facebook Fanpage: CHỈ người được phân quyền Fanpage đó mới thấy
                OR (
                    n.type = 'MESSAGE'
                    AND (n.data->>'channel_id') IS NULL
                    AND ((n.data->>'module') = 'fb-fanpage' OR COALESCE(n.link, '') LIKE '#fb-fanpage%')
                    AND (
                        CASE
                            WHEN jsonb_typeof(n.data->'allowed_user_ids') = 'array'
                                THEN (n.data->'allowed_user_ids') @> to_jsonb(($1)::int)
                            -- Thông báo cũ (chưa có danh sách phân quyền): chỉ Admin/Giám đốc Hội sở
                            ELSE EXISTS (
                                SELECT 1 FROM users u_hq
                                WHERE u_hq.id = $1
                                  AND UPPER(COALESCE(u_hq.role, '')) IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR')
                            )
                        END
                    )
                )

                -- 3. Các thông báo nghiệp vụ hệ thống khác (ORDER, QUOTATION, SYSTEM...)
                OR (
                    n.type != 'MESSAGE'
                    AND (
                        $2 IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC')
                        OR (
                            (n.target_roles = '[]'::jsonb OR n.target_roles ? $2)
                            AND (
                                COALESCE(n.link, '') = ''
                                OR NOT EXISTS (
                                    SELECT 1 FROM users u_perm
                                    WHERE u_perm.id = $1
                                      AND COALESCE(u_perm.custom_modules::text, '') LIKE '%"' || split_part(regexp_replace(n.link, '^#', ''), '?', 1) || ':NONE"%'
                                )
                            )
                            AND (
                                n.type != 'ORDER'
                                OR NOT EXISTS (
                                    SELECT 1 FROM users u_perm
                                    WHERE u_perm.id = $1
                                      AND (
                                          COALESCE(u_perm.custom_modules::text, '') LIKE '%"order-history:NONE"%'
                                          OR COALESCE(u_perm.custom_modules::text, '') LIKE '%"sale-orders:NONE"%'
                                      )
                                )
                            )
                            AND (
                                n.type != 'QUOTATION'
                                OR NOT EXISTS (
                                    SELECT 1 FROM users u_perm
                                    WHERE u_perm.id = $1
                                      AND (
                                          COALESCE(u_perm.custom_modules::text, '') LIKE '%"boq-list:NONE"%'
                                          OR COALESCE(u_perm.custom_modules::text, '') LIKE '%"sale-boq:NONE"%'
                                          OR COALESCE(u_perm.custom_modules::text, '') LIKE '%"quote-builder:NONE"%'
                                      )
                                )
                            )
                        )
                    )
                )
            )
        )
    )
`;

/**
 * Lấy danh sách thông báo cho người dùng kèm trạng thái đã đọc
 */
async function getNotificationsForUser(userId, userRole, limit = 50) {
    try {
        const uId = parseInt(userId, 10);
        const uRole = String(userRole || '').toUpperCase().trim();
        const maxLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);

        const res = await pool.query(`
            SELECT n.*,
                   (CASE WHEN r.read_at IS NOT NULL THEN TRUE ELSE FALSE END) AS is_read
            FROM app_notifications n
            LEFT JOIN app_notification_reads r ON n.id = r.notification_id AND r.user_id = $1
            WHERE ${NOTIFICATION_PERMISSION_WHERE_SQL}
            ORDER BY n.created_at DESC
            LIMIT $3
        `, [uId, uRole, maxLimit]);

        return res.rows;
    } catch (err) {
        console.error('❌ [NotificationService] Lỗi getNotificationsForUser:', err.message);
        return [];
    }
}

// ========================================================
// BỘ NHỚ ĐỆM RAM CHO UNREAD COUNT (Giảm 80% query app_notifications)
// ========================================================
const unreadCountCache = new Map(); // key: `${userId}_${userRole}` -> { count, expiresAt }
const UNREAD_CACHE_TTL_MS = 60 * 1000; // 60 giây (tự động invalidate ngay khi có thông báo mới hoặc đọc thông báo)

function invalidateUnreadCountCache(userId = null) {
    if (userId) {
        for (const key of unreadCountCache.keys()) {
            if (key.startsWith(`${userId}_`)) {
                unreadCountCache.delete(key);
            }
        }
    } else {
        unreadCountCache.clear();
    }
}

/**
 * Đếm số lượng thông báo chưa đọc của người dùng
 */
async function getUnreadCount(userId, userRole) {
    try {
        const uId = parseInt(userId, 10);
        const uRole = String(userRole || '').toUpperCase().trim();
        const cacheKey = `${uId}_${uRole}`;
        const now = Date.now();

        const cached = unreadCountCache.get(cacheKey);
        if (cached && now < cached.expiresAt) {
            return cached.count;
        }

        const res = await pool.query(`
            SELECT COUNT(*)::int AS unread_count
            FROM app_notifications n
            LEFT JOIN app_notification_reads r ON n.id = r.notification_id AND r.user_id = $1
            WHERE r.read_at IS NULL
              AND ${NOTIFICATION_PERMISSION_WHERE_SQL}
        `, [uId, uRole]);

        const count = res.rows[0] ? res.rows[0].unread_count : 0;
        unreadCountCache.set(cacheKey, { count, expiresAt: now + UNREAD_CACHE_TTL_MS });
        return count;
    } catch (err) {
        console.error('❌ [NotificationService] Lỗi getUnreadCount:', err.message);
        return 0;
    }
}

/**
 * Đánh dấu 1 thông báo là đã đọc
 */
async function markAsRead(userId, notificationId) {
    try {
        const uId = parseInt(userId, 10);
        const nId = parseInt(notificationId, 10);

        await pool.query(`
            INSERT INTO app_notification_reads (user_id, notification_id, read_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT (user_id, notification_id) DO UPDATE SET read_at = NOW()
        `, [uId, nId]);

        invalidateUnreadCountCache(uId);
        return true;
    } catch (err) {
        console.error('❌ [NotificationService] Lỗi markAsRead:', err.message);
        return false;
    }
}

/**
 * Đánh dấu TẤT CẢ thông báo là đã đọc
 */
async function markAllAsRead(userId, userRole) {
    try {
        const uId = parseInt(userId, 10);
        const uRole = String(userRole || '').toUpperCase().trim();

        const unreadRes = await pool.query(`
            SELECT n.id
            FROM app_notifications n
            LEFT JOIN app_notification_reads r ON n.id = r.notification_id AND r.user_id = $1
            WHERE r.read_at IS NULL
              AND ${NOTIFICATION_PERMISSION_WHERE_SQL}
        `, [uId, uRole]);

        if (unreadRes.rows.length > 0) {
            const ids = unreadRes.rows.map(r => r.id);
            await pool.query(`
                INSERT INTO app_notification_reads (user_id, notification_id, read_at)
                SELECT $1, unnest($2::int[]), NOW()
                ON CONFLICT (user_id, notification_id) DO NOTHING
            `, [uId, ids]);
        }

        invalidateUnreadCountCache(uId);
        return true;
    } catch (err) {
        console.error('❌ [NotificationService] Lỗi markAllAsRead:', err.message);
        return false;
    }
}

module.exports = {
    registerSSEClient,
    createNotification,
    broadcastToUsers,
    getNotificationsForUser,
    getUnreadCount,
    markAsRead,
    markAllAsRead
};
