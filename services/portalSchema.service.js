/**
 * SUNGO – Cấu trúc DB cho cổng khách hàng (portal)
 *
 * Tự chạy khi server khởi động (giống cách customers.route.js tự tạo bảng customer_logs).
 * AN TOÀN DỮ LIỆU:
 *   - Chỉ THÊM cột / bảng / index (IF NOT EXISTS). Không xoá, không sửa dữ liệu có sẵn.
 *   - Lần ĐẦU TIÊN (khi cột portal_status chưa tồn tại) mới phân loại tài khoản cũ,
 *     ghi vào cột MỚI portal_status và bảng MỚI portal_registrations. Các lần sau bỏ qua.
 *   - Cả khối chạy trong 1 transaction + khoá advisory: nhiều server khởi động cùng lúc
 *     cũng chỉ một cái chạy, lỗi giữa chừng thì tự huỷ toàn bộ.
 */
const pool = require('../config/database');

const PORTAL_SCHEMA_SQL = `
BEGIN;
SELECT pg_advisory_xact_lock(820261003);

-- Cột cũ portal bản trước đã dùng (thêm nếu DB chưa có)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email         VARCHAR(255);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_id     VARCHAR(255);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS avatar_url    TEXT;

-- Yêu cầu mở tài khoản (form đăng ký / Google) – CHƯA vào CRM cho tới khi nhân viên duyệt
CREATE TABLE IF NOT EXISTS portal_registrations (
    id                    SERIAL PRIMARY KEY,
    source                VARCHAR(20)  NOT NULL DEFAULT 'form',   -- form | google | legacy
    full_name             VARCHAR(150),
    shop_name             VARCHAR(200),
    phone                 VARCHAR(30),
    phone_digits          VARCHAR(20),
    email                 VARCHAR(255),
    province              VARCHAR(100),
    tax_code              VARCHAR(30),
    note                  TEXT,
    password_hash         VARCHAR(255),
    google_id             VARCHAR(255),
    suggested_customer_id INTEGER,
    status                VARCHAR(20)  NOT NULL DEFAULT 'pending', -- pending | approved | rejected
    customer_id           INTEGER,
    reviewed_by           INTEGER,
    reviewed_by_name      VARCHAR(150),
    reviewed_at           TIMESTAMPTZ,
    reject_reason         TEXT,
    ip                    VARCHAR(64),
    created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_portal_reg_status ON portal_registrations (status, created_at);
CREATE INDEX IF NOT EXISTS idx_portal_reg_phone  ON portal_registrations (phone_digits);
CREATE INDEX IF NOT EXISTS idx_portal_reg_google ON portal_registrations (google_id);

-- Lần đầu: thêm portal_status và phân loại tài khoản đang dùng portal bản cũ
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_name = 'customers' AND column_name = 'portal_status') THEN
        ALTER TABLE customers ADD COLUMN portal_status VARCHAR(20) NOT NULL DEFAULT 'none';

        -- Khách ERP đã từng dùng portal (có mật khẩu hoặc đã liên kết Google) → vẫn cho dùng
        UPDATE customers SET portal_status = 'active'
        WHERE (password_hash IS NOT NULL OR google_id IS NOT NULL)
          AND COALESCE(customer_code, '') !~ '^(GG|AP|EM)[0-9]+$';

        -- Hồ sơ tự tạo qua Google/Apple/Email OTP của bản cũ → đưa vào danh sách chờ duyệt
        INSERT INTO portal_registrations (source, full_name, phone, phone_digits, email, suggested_customer_id, note)
        SELECT 'legacy', COALESCE(NULLIF(full_name, ''), name), phone,
               regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), email, id,
               'Hồ sơ do bản portal cũ tự tạo (mã ' || customer_code || '), chưa từng được nhân viên xác minh'
        FROM customers
        WHERE COALESCE(customer_code, '') ~ '^(GG|AP|EM)[0-9]+$';
    END IF;
END $$;

-- Tương thích nếu đã lỡ chạy file SQL bản trước (có trạng thái pending/rejected trên customers):
-- chuyển các hồ sơ đó sang danh sách chờ duyệt, rồi đưa cột về 'none'.
INSERT INTO portal_registrations (source, full_name, phone, phone_digits, email, suggested_customer_id, note)
SELECT 'legacy', COALESCE(NULLIF(c.full_name, ''), c.name), c.phone,
       regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g'), c.email, c.id,
       'Hồ sơ chờ duyệt từ phiên bản trước'
FROM customers c
WHERE c.portal_status = 'pending'
  AND NOT EXISTS (SELECT 1 FROM portal_registrations r WHERE r.suggested_customer_id = c.id AND r.status = 'pending');
UPDATE customers SET portal_status = 'none' WHERE portal_status IN ('pending', 'rejected');

ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_failed_logins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_locked_until  TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_token_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_approved_by   INTEGER;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_approved_at   TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_last_login_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_set_at      TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_customers_portal_status') THEN
        ALTER TABLE customers ADD CONSTRAINT chk_customers_portal_status
            CHECK (portal_status IN ('none', 'active', 'locked'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_customers_portal_status ON customers (portal_status);
CREATE INDEX IF NOT EXISTS idx_customers_email_lower   ON customers (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_customers_google_id     ON customers (google_id);
CREATE INDEX IF NOT EXISTS idx_customers_phone_digits  ON customers ((regexp_replace(COALESCE(phone, ''), '\\D', '', 'g')));
CREATE INDEX IF NOT EXISTS idx_orders_customer_id      ON orders (customer_id);

-- Link đặt mật khẩu dùng 1 lần (chỉ lưu SHA-256)
CREATE TABLE IF NOT EXISTS portal_tokens (
    id          BIGSERIAL PRIMARY KEY,
    customer_id INTEGER     NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    token_hash  CHAR(64)    NOT NULL UNIQUE,
    purpose     VARCHAR(30) NOT NULL DEFAULT 'set_password',
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    created_by  INTEGER,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_portal_tokens_customer ON portal_tokens (customer_id);

-- Nhật ký thao tác (đăng nhập, duyệt, khoá, tạo link...)
CREATE TABLE IF NOT EXISTS portal_audit_log (
    id              BIGSERIAL PRIMARY KEY,
    customer_id     INTEGER,
    registration_id INTEGER,
    actor_type      VARCHAR(20) NOT NULL,
    actor_id        INTEGER,
    actor_name      VARCHAR(150),
    action          VARCHAR(50) NOT NULL,
    detail          JSONB,
    ip              VARCHAR(64),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE portal_audit_log ADD COLUMN IF NOT EXISTS registration_id INTEGER;
ALTER TABLE portal_audit_log ADD COLUMN IF NOT EXISTS actor_name VARCHAR(150);
CREATE INDEX IF NOT EXISTS idx_portal_audit_time     ON portal_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_portal_audit_customer ON portal_audit_log (customer_id, created_at);

COMMIT;
`;

let readyPromise = null;

/** Đảm bảo cấu trúc DB (chạy 1 lần mỗi lần khởi động; các lần gọi sau dùng lại kết quả) */
function ensurePortalSchema() {
    if (!readyPromise) {
        readyPromise = (async () => {
            const client = await pool.connect();
            try {
                await client.query(PORTAL_SCHEMA_SQL);
                console.log('✅ [Portal] Cấu trúc DB cổng khách hàng đã sẵn sàng');
            } catch (e) {
                try { await client.query('ROLLBACK'); } catch (_) {}
                console.error('⚠️ [Portal] Lỗi khởi tạo cấu trúc DB:', e.message);
                readyPromise = null; // cho phép thử lại ở request sau
                throw e;
            } finally {
                client.release();
            }
        })();
    }
    return readyPromise;
}

module.exports = { ensurePortalSchema, PORTAL_SCHEMA_SQL };
