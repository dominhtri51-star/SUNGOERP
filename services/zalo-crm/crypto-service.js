const crypto = require('crypto');
const { CONFIG, legacySecrets } = require('./config');

// Khoá AES-256 dẫn xuất từ secret ngẫu nhiên của từng máy chủ
const ENCRYPTION_KEY = crypto.createHash('sha256').update('zcrm-enc:' + CONFIG.APP_SECRET).digest();

// Khoá cũ (chỉ để giải mã dữ liệu cũ) – lấy từ biến môi trường ZALO_SECRET_OLD, KHÔNG ghi cứng trong mã nguồn
const keyOf = secret => crypto.createHash('sha256').update('zcrm-enc:' + secret).digest();
const getFallbackKeys = () => legacySecrets().filter(x => x !== CONFIG.APP_SECRET).map(keyOf);

/** Mã hoá dữ liệu nhạy cảm (session/cookie Zalo) bằng AES-256-GCM */
function encryptData(text) {
  if (text == null) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return JSON.stringify({
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    data: ciphertext.toString('hex')
  });
}

function tryDecryptWithKey(payload, key) {
  try {
    const { iv, tag, data } = JSON.parse(payload);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
    decipher.setAuthTag(Buffer.from(tag, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Giải mã; trả về { text, legacy } – legacy=true nghĩa là phải dùng khoá cũ (nên mã hoá lại bằng khoá hiện tại) */
function decryptDataEx(payload) {
  if (!payload) return { text: null, legacy: false };
  const primary = tryDecryptWithKey(payload, ENCRYPTION_KEY);
  if (primary !== null) return { text: primary, legacy: false };
  for (const k of getFallbackKeys()) {
    const fb = tryDecryptWithKey(payload, k);
    if (fb !== null) return { text: fb, legacy: true };
  }
  return { text: null, legacy: false };
}

function decryptData(payload) {
  return decryptDataEx(payload).text;
}

/** Băm mật khẩu PBKDF2-SHA256, 100.000 vòng, salt ngẫu nhiên */
function hashPassword(password, salt = null) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, 100000, 32, 'sha256').toString('hex');
  return { hash, salt };
}

/** So sánh hằng thời gian để chống timing attack */
function verifyPassword(password, hash, salt) {
  if (!hash || !salt || typeof password !== 'string') return false;
  const candidate = Buffer.from(hashPassword(password, salt).hash, 'hex');
  const stored = Buffer.from(hash, 'hex');
  return candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored);
}

// Hash giả để tốn thời gian như nhau khi username không tồn tại
const DUMMY_CREDENTIAL = hashPassword('dummy-password-for-timing');

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/** Chỉ lưu hash của token trong DB */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateTempPassword() {
  return crypto.randomBytes(6).toString('base64url') + 'a' + crypto.randomInt(10, 99);
}

function validatePasswordStrength(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Mật khẩu mới phải có ít nhất 8 ký tự.';
  if (pw.length > 128) return 'Mật khẩu quá dài.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Mật khẩu phải gồm cả chữ và số.';
  if (['12345678', 'password1', 'abc12345', '123456789a'].includes(pw.toLowerCase())) return 'Mật khẩu quá dễ đoán.';
  return null;
}

/** Ẩn SĐT khách với vai trò Sales: 0912.345.678 -> 0912.***.678 */
function maskPhone(phone, role) {
  if (!phone) return '';
  if (role === 'admin' || role === 'accountant') return phone;
  const parts = String(phone).split('.');
  if (parts.length === 3) return `${parts[0]}.***.${parts[2]}`;
  const clean = String(phone).replace(/\s+/g, '');
  if (clean.length >= 7) return `${clean.slice(0, 4)}***${clean.slice(-3)}`;
  return '*******';
}

module.exports = {
  encryptData,
  decryptData,
  decryptDataEx,
  hashPassword,
  verifyPassword,
  DUMMY_CREDENTIAL,
  generateToken,
  hashToken,
  generateTempPassword,
  validatePasswordStrength,
  maskPhone
};
