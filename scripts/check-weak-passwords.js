/**
 * KIỂM TRA MẬT KHẨU YẾU (CHỈ ĐỌC – không sửa dữ liệu)
 * Chạy trên máy có file .env (DATABASE_URL):   node scripts/check-weak-passwords.js
 * Liệt kê tài khoản đang dùng mật khẩu phổ biến/dễ đoán hoặc còn lưu mật khẩu dạng chữ thường.
 */
try { require('dotenv').config(); } catch (e) {}
const bcrypt = require('bcryptjs');
const pool = require('../config/database');

const COMMON = ['123456', '12345678', '123456789', '1234567', '111111', '000000', '123123', 'abc123', 'password',
    'admin', 'admin123', 'sungo', 'sungo123', 'sungo@123', 'Sungo@123', 'solar', 'solar123', '1', '123', 'qwerty', '88888888'];

(async () => {
    const { rows } = await pool.query("SELECT id, username, role, password FROM users ORDER BY id");
    let weak = 0;
    for (const u of rows) {
        const pw = String(u.password || '');
        const isHash = pw.startsWith('$2a$') || pw.startsWith('$2b$') || pw.startsWith('$2y$');
        const cands = COMMON.concat([u.username, String(u.username || '') + '123', String(u.username || '') + '@123']);
        let hit = null;
        if (!isHash) hit = '(đang lưu dạng chữ thường – chưa mã hoá)';
        else for (const c of cands) { if (c && await bcrypt.compare(c, pw)) { hit = 'mật khẩu dễ đoán'; break; } }
        if (hit) { weak++; console.log(`⚠️  #${u.id} ${u.username} [${u.role}] → ${hit}`); }
    }
    console.log(weak ? `\nCó ${weak}/${rows.length} tài khoản cần đổi mật khẩu ngay.` : `\n✅ ${rows.length} tài khoản: không phát hiện mật khẩu yếu phổ biến.`);
    await pool.end();
})().catch(e => { console.error('Lỗi:', e.message); process.exit(1); });
