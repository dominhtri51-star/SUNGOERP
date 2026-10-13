const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

/**
 * Secret dùng để dẫn xuất khoá mã hoá AES-256 cho phiên Zalo CRM.
 * - Ưu tiên biến môi trường ZALO_SECRET (>= 32 ký tự).
 * - Nếu không có, suy ra từ JWT_SECRET hoặc chuỗi kết nối PostgreSQL (DATABASE_URL)
 *   để đảm bảo giống nhau 100% giữa tất cả instance Cloud Run mà không cần file data/.app_secret cục bộ.
 */
function loadSecret() {
  if (process.env.ZALO_SECRET && process.env.ZALO_SECRET.length >= 32) {
    return process.env.ZALO_SECRET;
  }
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32) {
    return crypto.createHmac('sha256', process.env.JWT_SECRET).update('sungo-zalo-crm-v1').digest('hex');
  }
  const base = process.env.DATABASE_URL || process.env.DB_PASSWORD;
  if (base) {
    return crypto.createHmac('sha256', String(base)).update('sungo-zalo-crm/prod/v1').digest('hex');
  }
  const file = path.join(__dirname, '../../data/.app_secret');
  if (fs.existsSync(file)) {
    try {
      const s = fs.readFileSync(file, 'utf8').trim();
      if (s) return s;
    } catch (e) {}
  }
  return 'sungo-default-zalo-crm-secret-key-at-least-32-chars';
}

const CONFIG = {
  PORT: Number(process.env.PORT) || 3000,
  HOST: process.env.HOST || '0.0.0.0',
  APP_SECRET: loadSecret(),
  SESSION_TTL_MS: 12 * 60 * 60 * 1000,
  ALLOWED_ORIGINS: (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  DEFAULT_REMINDER_TIME: '09:00',
  BANK_INFO: process.env.BANK_INFO || '',

  /* Chống bị Zalo khoá: giới hạn & giãn cách gửi tin cho MỖI tài khoản Zalo */
  ZALO_MAX_PER_HOUR: Number(process.env.ZALO_MAX_PER_HOUR) || 60,
  ZALO_MANUAL_GAP_MIN_MS: 1500,          // nhân viên chat tay: 1.5–3 giây giữa 2 tin
  ZALO_MANUAL_GAP_MAX_MS: 3000,
  ZALO_AUTO_GAP_MIN_MS: 25_000,          // nhắc nợ tự động: 25–60 giây giữa 2 khách
  ZALO_AUTO_GAP_MAX_MS: 60_000,
  ZALO_AUTO_MAX_PER_RUN: Number(process.env.ZALO_AUTO_MAX_PER_RUN) || 30 // tối đa tin nhắc nợ / tài khoản / ngày
};

module.exports = { CONFIG, loadSecret };
