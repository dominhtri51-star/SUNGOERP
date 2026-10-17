-- =========================================================================
-- Thêm cột customer_id cho bảng quotations
-- =========================================================================
-- MỤC ĐÍCH
--   Bảng quotations hiện chỉ lưu tên khách dạng chữ và số điện thoại, không
--   có mã khách. Vì vậy báo giá không truy ngược được hồ sơ CRM, và khi
--   chuyển báo giá thành đơn hàng thì mã khách bị mất, dù bảng orders có sẵn
--   cột customer_id.
--
-- TÍNH CHẤT
--   Chỉ CỘNG THÊM một cột cho phép rỗng. Không sửa, không xoá cột nào.
--   Không đặt ràng buộc khoá ngoại, để báo giá cũ chưa có mã khách vẫn tồn
--   tại bình thường và việc xoá khách không kéo theo xoá báo giá.
--   Giống hệt cách bảng contracts đã được thêm customer_id trước đây.
--
-- TRƯỚC KHI CHẠY - BẮT BUỘC SAO LƯU
--   pg_dump "$DATABASE_URL" -t quotations --format=custom \
--     -f quotations-$(date +%F-%H%M).dump
--   Kiểm tra file sao lưu khác 0 byte rồi mới chạy tiếp.
--   Nên chạy ngoài giờ làm việc.
--
-- KHÔI PHỤC
--   Cách 1 - chỉ bỏ cột vừa thêm, dữ liệu cũ không đụng tới:
--     ALTER TABLE quotations DROP COLUMN IF EXISTS customer_id;
--   Cách 2 - phục hồi toàn bộ bảng từ file sao lưu:
--     pg_restore -d "$DATABASE_URL" --clean --if-exists -t quotations <file>.dump
--
-- GHI CHÚ
--   Mã nguồn tự dò xem cột đã tồn tại chưa. Chưa chạy file này thì hệ thống
--   vẫn chạy y như cũ, chỉ là báo giá chưa gắn được mã khách.
-- =========================================================================

BEGIN;

ALTER TABLE quotations ADD COLUMN IF NOT EXISTS customer_id INT;

CREATE INDEX IF NOT EXISTS idx_quotations_customer_id ON quotations(customer_id);

COMMIT;

-- Kiểm tra sau khi chạy (chỉ đọc):
--   SELECT column_name, data_type, is_nullable
--   FROM information_schema.columns
--   WHERE table_name = 'quotations' AND column_name = 'customer_id';
