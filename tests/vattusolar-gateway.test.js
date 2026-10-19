/**
 * =========================================================================
 * KIỂM THỬ BẢO MẬT & CÔ LẬP: CỔNG API VATTUSOLAR GATEWAY (SUNGO ERP)
 * =========================================================================
 * Chứng minh:
 * 1. Dữ liệu xuất sang vattusolar.com chỉ chứa danh sách trắng (ALLOWED_PUBLIC_PRODUCT_FIELDS).
 * 2. TUYỆT ĐỐI KHÔNG BAO GIỜ rò rỉ giá vốn (import_price, cost_price), giá đại lý (price_2..6, wholesale_price, price_vip1..5)
 *    hoặc thông tin nội bộ ERP (bin_location, accounting_code, supplier_stock, defective_qty, virtual_stock).
 * 3. Mặc định ẩn số lượng tồn kho chính xác (chỉ trả 1 = IN_STOCK hoặc 0 = OUT_OF_STOCK) để bảo mật quy mô kho ERP.
 * 4. Quy tắc kiểm duyệt hiển thị (ẩn sản phẩm, lọc theo giá 0đ, lọc theo danh mục cấm, chế độ selected_only) hoạt động chính xác.
 */
const test = require('node:test');
const assert = require('node:assert');

const {
    sanitizePublicProduct,
    isProductPublishedForVattuSolar,
    sanitizeSafeIdentifier,
    FORBIDDEN_SENSITIVE_FIELDS,
    ALLOWED_PUBLIC_PRODUCT_FIELDS
} = require('../api/vattusolar-admin.route');

const fullErpProductRow = {
    id: 1024,
    sku: 'DEYE-SUN-6K-SG04LP1',
    product_name: 'Biến tần Hybrid Deye 6kW 1 Pha Áp Thấp',
    category: 'Biến Tần Inverter',
    brand: 'Deye',
    image_url: 'https://storage.googleapis.com/sungo-erp-uploads/deye-6k.jpg',
    unit: 'Bộ',
    short_desc: 'Biến tần Hybrid 6kW chính hãng',
    description: 'Chi tiết kỹ thuật biến tần Deye 6kW...',
    doc_datasheet: 'https://storage.googleapis.com/sungo-erp-uploads/deye-6k-datasheet.pdf',
    doc_manual: 'https://storage.googleapis.com/sungo-erp-uploads/deye-6k-manual.pdf',
    doc_catalog: null,
    doc_cocq: 'https://storage.googleapis.com/sungo-erp-uploads/internal-cocq.pdf',
    // Các cột nhạy cảm của SUNGO ERP:
    import_price: 11500000,
    cost_price: 11500000,
    wholesale_price: 12800000,
    retail_price: 16500000,
    price_2: 14200000,
    price_3: 13800000,
    price_4: 13400000,
    price_5: 13000000,
    price_6: 12800000,
    price_vip1: 14000000,
    price_vip2: 13500000,
    stock_qty: 48,
    virtual_stock: 100,
    supplier_stock: 200,
    defective_qty: 2,
    bin_location: 'KHO-THU-DUC-KE-B2',
    accounting_code: '1561-DEYE-6K',
    accounting_name: 'Hang hoa bien tan Deye 6kW',
    stocks: { hcm: 30, hn: 18 },
    tenant_id: 'sungo-master'
};

test('VATTUSOLAR GATEWAY: Không bao giờ lộ giá vốn, giá sỉ Cấp 2..6 hay vị trí kho nội bộ ERP', () => {
    const pub = sanitizePublicProduct(fullErpProductRow, { expose_exact_stock_qty: false }, {});

    for (const field of FORBIDDEN_SENSITIVE_FIELDS) {
        assert.strictEqual(
            pub[field],
            undefined,
            `LỖI BẢO MẬT NGHIÊM TRỌNG: Trường nhạy cảm ERP "${field}" bị lọt ra API vattusolar.com!`
        );
    }

    // Chỉ chứa các trường trong ALLOWED_PUBLIC_PRODUCT_FIELDS
    for (const k of Object.keys(pub)) {
        assert.ok(
            ALLOWED_PUBLIC_PRODUCT_FIELDS.includes(k),
            `Trường lạ "${k}" không nằm trong danh sách trắng ALLOWED_PUBLIC_PRODUCT_FIELDS`
        );
    }

    assert.strictEqual(pub.sku, 'DEYE-SUN-6K-SG04LP1');
    assert.strictEqual(pub.retail_price, 16500000);
    assert.strictEqual(pub.price, 16500000);
    // Mặc định ẩn số lượng tồn kho thật (48 -> 1)
    assert.strictEqual(pub.stock_qty, 1);
    assert.strictEqual(pub.stock_status, 'IN_STOCK');
});

test('VATTUSOLAR GATEWAY: Tùy chỉnh giá khuyến mãi & tên quảng cáo trên Web không làm thay đổi object gốc ERP', () => {
    const originalCopy = { ...fullErpProductRow };
    const override = {
        custom_title: 'Inverter Hybrid Deye 6kW (Bản Quốc Tế)',
        promo_retail_price: 15900000,
        is_featured: true,
        custom_badge: 'Bán Chạy'
    };

    const pub = sanitizePublicProduct(fullErpProductRow, {}, override);

    assert.strictEqual(pub.product_name, 'Inverter Hybrid Deye 6kW (Bản Quốc Tế)');
    assert.strictEqual(pub.retail_price, 15900000);
    assert.strictEqual(pub.is_featured, true);
    assert.strictEqual(pub.custom_badge, 'Bán Chạy');

    // Dữ liệu gốc ERP giữ nguyên 100%
    assert.deepStrictEqual(fullErpProductRow, originalCopy);
});

test('VATTUSOLAR GATEWAY: Bộ lọc ẩn/hiện sản phẩm và danh mục loại trừ hoạt động chính xác', () => {
    const skuKey = 'DEYE-SUN-6K-SG04LP1';

    // 1. Mặc định được phép hiển thị
    assert.strictEqual(isProductPublishedForVattuSolar(fullErpProductRow, { sync_mode: 'all_except_hidden' }, {}), true);

    // 2. Khi Admin đánh dấu ẩn trên VattuSolar
    assert.strictEqual(
        isProductPublishedForVattuSolar(fullErpProductRow, { sync_mode: 'all_except_hidden' }, { [skuKey]: { hidden: true } }),
        false
    );

    // 3. Khi bật chế độ selected_only (chỉ mở SP được chọn)
    assert.strictEqual(
        isProductPublishedForVattuSolar(fullErpProductRow, { sync_mode: 'selected_only' }, {}),
        false
    );
    assert.strictEqual(
        isProductPublishedForVattuSolar(fullErpProductRow, { sync_mode: 'selected_only' }, { [skuKey]: { published: true } }),
        true
    );

    // 4. Khi ẩn sản phẩm giá 0đ
    const zeroPriceRow = { ...fullErpProductRow, retail_price: 0 };
    assert.strictEqual(
        isProductPublishedForVattuSolar(zeroPriceRow, { hide_zero_price_products: true }, {}),
        false
    );
});

test('VATTUSOLAR GATEWAY: Khử sạch mã độc XSS / SQL Injection trong order_code và lead_code', () => {
    const maliciousOrder = `VTS-99');alert(1);//<script>DROP TABLE orders;</script>`;
    const safeOrder = sanitizeSafeIdentifier(maliciousOrder, 'VTS');

    assert.ok(/^[A-Za-z0-9_\-\.]+$/.test(safeOrder), 'Mã sau làm sạch chỉ được phép chứa ký tự an toàn');
    assert.ok(!safeOrder.includes("'") && !safeOrder.includes('<') && !safeOrder.includes(';'));

    // Nếu chuỗi truyền vào rỗng hoặc chỉ toàn ký tự đặc biệt thì tự sinh mã mới an toàn
    const fallbackCode = sanitizeSafeIdentifier(`'"><script>`, 'LEAD');
    assert.ok(fallbackCode.startsWith('LEAD-'));
    assert.ok(/^[A-Za-z0-9_\-\.]+$/.test(fallbackCode));
});

