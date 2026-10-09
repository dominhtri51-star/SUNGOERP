/**
 * /api/security – Nhật ký đăng nhập & cảnh báo tấn công
 *  Nhân viên:  GET /me/logins · POST /me/events/:id/confirm · POST /me/events/:id/not-me · POST /me/logout-all
 *  Quản trị:   GET /admin/overview · GET /admin/events · POST /admin/events/:id/resolve
 *              POST /admin/users/:id/logout-all · POST /admin/block-ip · GET|POST /admin/settings
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const sec = require('../services/loginSecurity.service');

const isAdmin = u => !!u && sec.ADMIN_ROLES.includes(String(u.role || '').toUpperCase());
const wrap = fn => async (req, res) => {
    try {
        if (!req.user || !req.user.id) return res.status(401).json({ success: false, message: 'Yêu cầu đăng nhập.' });
        await sec.ensureSchema();
        await fn(req, res, req.user);
    } catch (e) {
        console.error('[SECURITY API]', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ: ' + e.message });
    }
};
const adminOnly = fn => wrap(async (req, res, u) => {
    if (!isAdmin(u)) return res.status(403).json({ success: false, message: 'Chỉ Ban Giám Đốc / Quản trị viên.' });
    return fn(req, res, u);
});
const EVENT_COLS = `e.id, e.user_id, e.username, e.success, e.reason, e.ip, e.ip_chain, e.device, e.is_new_ip, e.is_new_device,
    e.risk, e.risk_reasons, e.alerted, e.status, e.handled_by,
    to_char(e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') AS at,
    to_char(e.handled_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS handled_at`;

// ------------------------------------------------------------------ NHÂN VIÊN
router.get('/me/logins', wrap(async (req, res, u) => {
    const ev = await pool.query(`SELECT ${EVENT_COLS} FROM login_events e WHERE e.user_id = $1 OR (e.user_id IS NULL AND e.username = $2)
        ORDER BY e.created_at DESC LIMIT 40`, [u.id, String(u.username || '').toLowerCase()]);
    const dev = await pool.query(`SELECT device, hits, to_char(last_seen AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI') AS last_seen
        FROM user_known_devices WHERE user_id = $1 ORDER BY last_seen DESC LIMIT 10`, [u.id]);
    const ips = await pool.query(`SELECT ip, hits, to_char(last_seen AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI') AS last_seen
        FROM user_known_ips WHERE user_id = $1 ORDER BY last_seen DESC LIMIT 10`, [u.id]);
    const cur = sec.clientIp(req);
    res.json({ success: true, data: ev.rows, devices: dev.rows, ips: ips.rows, current_ip: cur.ip,
        open_alerts: ev.rows.filter(x => x.status === 'OPEN' && x.user_id === u.id).length });
}));

router.post('/me/events/:id/confirm', wrap(async (req, res, u) => {
    const r = await pool.query(`UPDATE login_events SET status = 'CONFIRMED_ME', handled_by = $2, handled_at = NOW()
        WHERE id = $1 AND user_id = $2 AND status = 'OPEN' RETURNING id`, [parseInt(req.params.id, 10) || 0, u.id]);
    res.json({ success: !!r.rowCount, message: r.rowCount ? 'Đã xác nhận đây là bạn.' : 'Không tìm thấy cảnh báo.' });
}));

router.post('/me/events/:id/not-me', wrap(async (req, res, u) => {
    const r = await pool.query(`UPDATE login_events SET status = 'NOT_ME', risk = 'CRITICAL', handled_by = $2, handled_at = NOW()
        WHERE id = $1 AND user_id = $2 RETURNING ip, device, to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI') AS at`,
        [parseInt(req.params.id, 10) || 0, u.id]);
    if (!r.rowCount) return res.status(404).json({ success: false, message: 'Không tìm thấy lần đăng nhập này.' });
    const ev = r.rows[0];
    // IP đó không còn được coi là quen
    await pool.query(`DELETE FROM user_known_ips WHERE user_id = $1 AND ip = $2`, [u.id, ev.ip]);
    await sec.revokeAllSessions(u.id);
    await sec.notifyAdmins(`🚨 ${u.full_name || u.username} báo: "Không phải tôi đăng nhập"`,
        `Lần đăng nhập lúc ${ev.at} từ IP ${ev.ip} (${ev.device}) KHÔNG phải chủ tài khoản. Hệ thống đã đăng xuất mọi thiết bị của tài khoản này. Đề nghị: chặn IP và yêu cầu đổi mật khẩu.`,
        { kind: 'NOT_ME', user_id: u.id, ip: ev.ip });
    res.json({ success: true, logged_out: true, message: 'Đã đăng xuất mọi thiết bị và báo Ban quản trị. Hãy đăng nhập lại và ĐỔI MẬT KHẨU ngay.' });
}));

router.post('/me/logout-all', wrap(async (req, res, u) => {
    await sec.revokeAllSessions(u.id);
    res.json({ success: true, logged_out: true, message: 'Đã đăng xuất khỏi mọi thiết bị. Vui lòng đăng nhập lại.' });
}));

// ------------------------------------------------------------------ QUẢN TRỊ
router.get('/admin/overview', adminOnly(async (req, res) => {
    const k = await pool.query(`SELECT
        COUNT(*) FILTER (WHERE success AND created_at > NOW() - INTERVAL '24 hours')::int AS ok_24h,
        COUNT(*) FILTER (WHERE NOT success AND created_at > NOW() - INTERVAL '24 hours')::int AS fail_24h,
        COUNT(DISTINCT ip) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS ips_24h,
        COUNT(*) FILTER (WHERE is_new_ip AND created_at > NOW() - INTERVAL '7 days')::int AS new_ip_7d,
        COUNT(*) FILTER (WHERE status = 'OPEN' AND risk IN ('HIGH','CRITICAL'))::int AS open_high,
        COUNT(*) FILTER (WHERE status = 'OPEN')::int AS open_all,
        COUNT(*) FILTER (WHERE status = 'NOT_ME' AND created_at > NOW() - INTERVAL '30 days')::int AS not_me_30d
        FROM login_events`);
    const topFail = await pool.query(`SELECT ip, COUNT(*)::int AS fails, COUNT(DISTINCT username)::int AS users,
            to_char(MAX(created_at) AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI') AS last_at
        FROM login_events WHERE NOT success AND created_at > NOW() - INTERVAL '7 days'
        GROUP BY ip ORDER BY fails DESC LIMIT 8`);
    const daily = await pool.query(`SELECT to_char(d, 'MM-DD') AS day,
            COALESCE(SUM(CASE WHEN e.success THEN 1 ELSE 0 END),0)::int AS ok,
            COALESCE(SUM(CASE WHEN e.id IS NOT NULL AND NOT e.success THEN 1 ELSE 0 END),0)::int AS fail,
            COALESCE(SUM(CASE WHEN e.alerted THEN 1 ELSE 0 END),0)::int AS alerts
        FROM generate_series((NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 13, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, '1 day') d
        LEFT JOIN login_events e ON (e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = d
        GROUP BY d ORDER BY d`);
    const s = await sec.getSettings();
    res.json({ success: true, kpi: k.rows[0], top_fail_ips: topFail.rows, daily: daily.rows,
        blocked_ips: s.blocked_ips, trusted_ips: s.trusted_ips, your_ip: sec.clientIp(req).ip });
}));

router.get('/admin/events', adminOnly(async (req, res) => {
    const q = req.query || {};
    const where = [], args = [];
    const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
    if (q.view === 'alerts') where.push(`e.alerted = true`);
    if (q.view === 'open') where.push(`e.status = 'OPEN'`);
    if (q.view === 'fail') where.push(`e.success = false`);
    if (q.risk && ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(String(q.risk))) add(`e.risk = ?`, String(q.risk));
    if (q.q) { args.push('%' + String(q.q).trim() + '%'); const n = '$' + args.length; where.push(`(e.username ILIKE ${n} OR e.ip ILIKE ${n} OR COALESCE(u.full_name,'') ILIKE ${n})`); }
    if (q.ip) add(`e.ip = ?`, String(q.ip));
    const limit = Math.min(300, parseInt(q.limit, 10) || 100);
    const r = await pool.query(`SELECT ${EVENT_COLS}, u.full_name, u.role AS user_role, hb.full_name AS handled_by_name
        FROM login_events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN users hb ON hb.id = e.handled_by
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.created_at DESC LIMIT ${limit}`, args);
    res.json({ success: true, data: r.rows });
}));

router.post('/admin/events/:id/resolve', adminOnly(async (req, res, u) => {
    const r = await pool.query(`UPDATE login_events SET status = 'RESOLVED', handled_by = $2, handled_at = NOW()
        WHERE id = $1 AND status IN ('OPEN','NOT_ME') RETURNING id`, [parseInt(req.params.id, 10) || 0, u.id]);
    res.json({ success: !!r.rowCount, message: r.rowCount ? 'Đã đánh dấu xử lý xong.' : 'Cảnh báo không còn mở.' });
}));

router.post('/admin/events/resolve-all', adminOnly(async (req, res, u) => {
    const r = await pool.query(`UPDATE login_events SET status = 'RESOLVED', handled_by = $1, handled_at = NOW()
        WHERE status = 'OPEN' AND risk IN ('LOW','MEDIUM')`, [u.id]);
    res.json({ success: true, message: `Đã đóng ${r.rowCount} cảnh báo mức thấp/trung bình.` });
}));

router.post('/admin/users/:id/logout-all', adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const r = await pool.query(`SELECT id, username FROM users WHERE id = $1`, [id]);
    if (!r.rowCount) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản.' });
    await sec.revokeAllSessions(id);
    res.json({ success: true, message: `Đã đăng xuất mọi thiết bị của ${r.rows[0].username}.` });
}));

router.post('/admin/block-ip', adminOnly(async (req, res, u) => {
    const ip = String((req.body || {}).ip || '').trim();
    const unblock = !!(req.body || {}).unblock;
    if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return res.status(400).json({ success: false, message: 'IP không hợp lệ.' });
    if (!unblock && ip === sec.clientIp(req).ip) return res.status(400).json({ success: false, message: 'Không thể chặn chính IP bạn đang dùng.' });
    const s = await sec.getSettings();
    const list = new Set(s.blocked_ips || []);
    unblock ? list.delete(ip) : list.add(ip);
    await sec.saveSettings({ blocked_ips: Array.from(list) }, u.id);
    res.json({ success: true, message: unblock ? `Đã bỏ chặn ${ip}.` : `Đã chặn đăng nhập từ ${ip}.`, blocked_ips: Array.from(list) });
}));

router.get('/admin/settings', adminOnly(async (req, res) => {
    res.json({ success: true, data: await sec.getSettings(), your_ip: sec.clientIp(req).ip });
}));
router.post('/admin/settings', adminOnly(async (req, res, u) => {
    const s = await sec.saveSettings(req.body || {}, u.id);
    res.json({ success: true, data: s, message: 'Đã lưu cài đặt bảo mật.' });
}));

module.exports = router;
