-- =========================================================================
-- Bảng nhật ký chỉnh sửa giá - để Giám đốc kiểm tra
-- =========================================================================
-- MỤC ĐÍCH
--   Lưu lại mọi lần giá bán khác với chính sách giá theo hạng khách, và mọi
--   lần bán dưới giá vốn, trên tất cả các kênh: báo giá, đơn hàng, POS, BOQ
--   và trợ lý AI. Không chặn nghiệp vụ, chỉ ghi nhận.
--
-- TÍNH CHẤT
--   Chỉ TẠO MỚI một bảng. Không sửa, không xoá bảng nào đang có.
--   Không có khoá ngoại để việc xoá sản phẩm hay khách không làm mất nhật ký.
--
-- TRƯỚC KHI CHẠY
--   Tạo bảng mới không ảnh hưởng dữ liệu cũ, nhưng vẫn nên sao lưu:
--     pg_dump "$DATABASE_URL" --schema-only -f schema-$(date +%F-%H%M).sql
--
-- KHÔI PHỤC
--   DROP TABLE IF EXISTS price_override_logs;
--
-- GHI CHÚ
--   Mã nguồn tự dò bảng. Chưa chạy file này thì hệ thống vẫn chạy bình
--   thường, chỉ là nhật ký được ghi ra log máy chủ thay vì lưu vào CSDL.
-- =========================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS price_override_logs (
    id                  SERIAL PRIMARY KEY,
    doc_type            VARCHAR(20),        -- QUOTATION | ORDER | POS
    doc_code            VARCHAR(100),
    doc_id              INTEGER,
    customer_id         INTEGER,
    tier                SMALLINT,
    tier_name           VARCHAR(50),
    product_id          INTEGER,
    sku                 VARCHAR(100),
    product_name        VARCHAR(255),
    expected_price      NUMERIC DEFAULT 0,  -- giá đúng chính sách
    actual_price        NUMERIC DEFAULT 0,  -- giá thực tế đã dùng
    difference          NUMERIC DEFAULT 0,
    price_field         VARCHAR(30),        -- cột giá lẽ ra phải dùng
    below_import_price  BOOLEAN DEFAULT FALSE,
    reason              VARCHAR(100),
    created_by_id       INTEGER,
    created_by_name     VARCHAR(150),
    created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_price_override_created  ON price_override_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_price_override_doc      ON price_override_logs(doc_type, doc_code);
CREATE INDEX IF NOT EXISTS idx_price_override_customer ON price_override_logs(customer_id);
CREATE INDEX IF NOT EXISTS idx_price_override_below    ON price_override_logs(below_import_price) WHERE below_import_price;

COMMIT;

-- Giám đốc xem nhanh (chỉ đọc):
--   SELECT created_at, created_by_name, doc_type, doc_code, product_name,
--          expected_price, actual_price, difference, below_import_price
--   FROM price_override_logs ORDER BY created_at DESC LIMIT 100;
