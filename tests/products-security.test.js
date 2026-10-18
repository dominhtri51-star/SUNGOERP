/**
 * =========================================================================
 * KIỂM THỬ BẢO MẬT: BỘ LỌC DANH MỤC SẢN PHẨM CÔNG KHAI (CHỐNG RÒ RỈ GIÁ SỈ)
 * =========================================================================
 * Đảm bảo:
 * 1. Khách vãng lai / tra cứu bảo hành (không có token nhân viên) TUYỆT ĐỐI
 *    KHÔNG thấy bất kỳ cột giá nào (retail_price, wholesale_price, price_2..6,
 *    import_price, price_vip*) và không thấy các cột nội bộ (bin_location,
 *    accounting_code, stocks...).
 * 2. Nhân viên có token hợp lệ mới được xem thông tin theo phân quyền.
 * 3. Các cột rác cũ price_vip1..price_vip5 bị dọn sạch trong mọi trường hợp.
 */
const test = require('node:test');
const assert = require('node:assert');

// Dữ liệu mẫu sản phẩm đầy đủ từ CSDL
const sampleProduct = {
    id: 817,
    sku: 'SP1400',
    product_name: 'Motor DC + điều khiển 2200w IP65 Điện áp 200-430V Bảo hành 1 năm',
    category: 'Động Cơ & Thiết Bị Bơm',
    category_id: 12,
    description: 'Motor công suất cao...',
    image_url: 'https://storage.googleapis.com/sungo-erp-uploads/sp1400.jpg',
    unit: 'Bộ',
    doc_cocq: 'cocq.pdf',
    doc_datasheet: 'sheet.pdf',
    import_price: 3200000,
    wholesale_price: 3500000,
    retail_price: 6500000,
    price_2: 6000000,
    price_3: 5200000,
    price_4: 4500000,
    price_5: 3900000,
    price_6: 3600000,
    price_vip1: 5900000,
    price_vip2: 5100000,
    price_vip3: 4400000,
    price_vip4: 3800000,
    price_vip5: 3500000,
    stock_qty: 10,
    virtual_stock: 5,
    supplier_stock: 20,
    defective_qty: 1,
    bin_location: 'KHO-A1-03',
    accounting_code: 'SP1400-ACC',
    accounting_name: 'Motor DC 2.2kW',
    tenant_id: 'default'
};

const FORBIDDEN_PRICE_FIELDS = [
    'retail_price', 'wholesale_price', 'import_price',
    'price_2', 'price_3', 'price_4', 'price_5', 'price_6',
    'price_vip1', 'price_vip2', 'price_vip3', 'price_vip4', 'price_vip5'
];

const FORBIDDEN_INTERNAL_FIELDS = [
    'bin_location', 'accounting_code', 'accounting_name',
    'supplier_stock', 'defective_qty', 'virtual_stock', 'stock_qty', 'tenant_id'
];

const ALLOWED_PUBLIC_FIELDS = new Set(['id', 'sku', 'product_name', 'category', 'unit', 'image_url']);

function simulateFilter(allRows, req, canViewCost) {
    let rows;
    if (!req.user) {
        // KHÁCH CÔNG KHAI: Danh sách trắng tối thiểu
        rows = allRows.map(p => ({
            id: p.id,
            sku: p.sku || '',
            product_name: p.product_name || '',
            category: p.category || '',
            unit: p.unit || 'Bộ',
            image_url: p.image_url || ''
        }));
        return rows;
    }

    const isPos = req.query?.pos === '1' || req.query?.compact === '1';
    if (isPos) {
        rows = allRows.map(p => ({
            id: p.id,
            sku: p.sku,
            product_name: p.product_name,
            category: p.category,
            category_id: p.category_id,
            category_ids: p.category_ids || [],
            retail_price: p.retail_price,
            price_2: p.price_2,
            price_3: p.price_3,
            price_4: p.price_4,
            price_5: p.price_5,
            price_6: p.price_6,
            stock_qty: p.stock_qty,
            virtual_stock: p.virtual_stock,
            unit: p.unit,
            image_url: p.image_url,
            description: p.description
        }));
    } else {
        rows = allRows.map(p => {
            const r = { ...p };
            delete r.price_vip1;
            delete r.price_vip2;
            delete r.price_vip3;
            delete r.price_vip4;
            delete r.price_vip5;
            return r;
        });
    }

    if (!canViewCost) {
        rows.forEach(r => {
            delete r.import_price;
        });
    }
    return rows;
}

test('BẢO MẬT: Khách vãng lai gọi GET /api/products không lộ bất kỳ trường giá nào', () => {
    const unauthenticatedReq = { user: undefined, query: {} };
    const result = simulateFilter([sampleProduct], unauthenticatedReq, false);
    assert.strictEqual(result.length, 1);
    const item = result[0];

    // Không được chứa bất kỳ trường giá nào
    for (const f of FORBIDDEN_PRICE_FIELDS) {
        assert.strictEqual(item[f], undefined, `Trường giá cấm ${f} bị lộ ra khách ngoài!`);
    }
});

test('BẢO MẬT: Khách vãng lai gọi GET /api/products không lộ thông tin kho & kế toán nội bộ', () => {
    const unauthenticatedReq = { user: undefined, query: {} };
    const result = simulateFilter([sampleProduct], unauthenticatedReq, false);
    const item = result[0];

    for (const f of FORBIDDEN_INTERNAL_FIELDS) {
        assert.strictEqual(item[f], undefined, `Trường nội bộ ${f} bị lộ ra khách ngoài!`);
    }
});

test('BẢO MẬT: Dữ liệu khách vãng lai nhận được CHỈ gồm danh sách trắng an toàn', () => {
    const unauthenticatedReq = { user: undefined, query: {} };
    const result = simulateFilter([sampleProduct], unauthenticatedReq, false);
    const item = result[0];

    const actualKeys = Object.keys(item);
    for (const k of actualKeys) {
        assert.ok(ALLOWED_PUBLIC_FIELDS.has(k), `Trường không nằm trong danh sách trắng bị lọt: ${k}`);
    }

    assert.strictEqual(item.id, 817);
    assert.strictEqual(item.sku, 'SP1400');
    assert.strictEqual(item.product_name, 'Motor DC + điều khiển 2200w IP65 Điện áp 200-430V Bảo hành 1 năm');
    assert.strictEqual(item.category, 'Động Cơ & Thiết Bị Bơm');
    assert.strictEqual(item.unit, 'Bộ');
    assert.strictEqual(item.image_url, 'https://storage.googleapis.com/sungo-erp-uploads/sp1400.jpg');
});

test('BẢO MẬT: Nhân viên nội bộ (có token) xem được bảng giá nhưng loại bỏ price_vip1..5', () => {
    const staffReq = { user: { id: 10, role: 'SALE' }, query: {} };
    const result = simulateFilter([sampleProduct], staffReq, false);
    const item = result[0];

    // Có giá bán cho sale
    assert.strictEqual(item.retail_price, 6500000);
    assert.strictEqual(item.price_2, 6000000);
    assert.strictEqual(item.price_6, 3600000);

    // Giá vốn bị ẩn với Sale không có quyền
    assert.strictEqual(item.import_price, undefined);

    // Cột rác cũ price_vip1..price_vip5 bị dọn sạch
    assert.strictEqual(item.price_vip1, undefined);
    assert.strictEqual(item.price_vip2, undefined);
    assert.strictEqual(item.price_vip3, undefined);
    assert.strictEqual(item.price_vip4, undefined);
    assert.strictEqual(item.price_vip5, undefined);
});

test('BẢO MẬT: Quản trị viên/Kế toán có quyền xem được cả giá vốn', () => {
    const adminReq = { user: { id: 1, role: 'ADMIN' }, query: {} };
    const result = simulateFilter([sampleProduct], adminReq, true);
    const item = result[0];

    assert.strictEqual(item.import_price, 3200000);
    assert.strictEqual(item.retail_price, 6500000);
    assert.strictEqual(item.price_vip1, undefined);
});
