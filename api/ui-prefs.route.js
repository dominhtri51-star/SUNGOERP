/**
 * SUNGO ERP – Lưu tuỳ chỉnh giao diện của từng nhân viên (thứ tự / ẩn icon màn hình Ứng Dụng)
 *
 * Tự nạp tại /api/ui-prefs (server.js auto-router), phía sau authMiddleware → bắt buộc token nhân viên.
 * Mỗi nhân viên chỉ đọc / ghi được tuỳ chỉnh của chính mình (theo req.user.id).
 *
 * AN TOÀN DỮ LIỆU: chỉ tạo 1 bảng MỚI `user_ui_prefs` (IF NOT EXISTS). Không đụng bảng nào khác.
 *
 *   GET /api/ui-prefs/launcher        → { success, layout: { order: [...], hidden: [...], updatedAt } | null }
 *   PUT /api/ui-prefs/launcher        { layout }  → lưu
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`
            CREATE TABLE IF NOT EXISTS user_ui_prefs (
                user_id    INTEGER     NOT NULL,
                pref_key   VARCHAR(50) NOT NULL,
                value      JSONB       NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (user_id, pref_key)
            )
        `).catch(e => { ready = null; throw e; });
    }
    return ready;
}
ensureTable().catch(e => console.warn('[ui-prefs] Chưa tạo được bảng user_ui_prefs:', e.message));

const ALLOWED_KEYS = new Set(['launcher']);
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,59}$/i;

function staffId(req) {
    const id = parseInt(req.user && req.user.id, 10);
    if (!id || (req.user && req.user.type === 'customer')) return null;
    return id;
}

function cleanIdList(v, max = 300) {
    if (!Array.isArray(v)) return [];
    const out = [];
    const seen = new Set();
    for (const x of v) {
        const s = String(x || '').trim();
        if (ID_RE.test(s) && !seen.has(s)) { seen.add(s); out.push(s); }
        if (out.length >= max) break;
    }
    return out;
}

router.get('/:key', async (req, res) => {
    try {
        const uid = staffId(req);
        if (!uid) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        if (!ALLOWED_KEYS.has(req.params.key)) return res.status(404).json({ success: false, message: 'Không hỗ trợ.' });
        await ensureTable();
        const r = await pool.query(`SELECT value FROM user_ui_prefs WHERE user_id = $1 AND pref_key = $2`, [uid, req.params.key]);
        return res.json({ success: true, layout: r.rows[0] ? r.rows[0].value : null });
    } catch (e) {
        console.error('[ui-prefs] GET error:', e.message);
        return res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

router.put('/:key', async (req, res) => {
    try {
        const uid = staffId(req);
        if (!uid) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        if (!ALLOWED_KEYS.has(req.params.key)) return res.status(404).json({ success: false, message: 'Không hỗ trợ.' });
        const l = (req.body && req.body.layout) || {};
        if (l.reset === true) {
            await ensureTable();
            await pool.query(`DELETE FROM user_ui_prefs WHERE user_id = $1 AND pref_key = $2`, [uid, req.params.key]);
            return res.json({ success: true, layout: null });
        }
        const value = {
            v: 1,
            order: cleanIdList(l.order),
            hidden: cleanIdList(l.hidden),
            updatedAt: Number.isFinite(Number(l.updatedAt)) ? Number(l.updatedAt) : Date.now()
        };
        await ensureTable();
        await pool.query(
            `INSERT INTO user_ui_prefs (user_id, pref_key, value, updated_at) VALUES ($1, $2, $3, NOW())
             ON CONFLICT (user_id, pref_key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
            [uid, req.params.key, JSON.stringify(value)]
        );
        return res.json({ success: true, layout: value });
    } catch (e) {
        console.error('[ui-prefs] PUT error:', e.message);
        return res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

module.exports = router;
