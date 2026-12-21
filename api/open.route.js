/**
 * SUNGO ERP – Cổng Open API Thương Mại Điện Tử, Sàn TMĐT & Website (/api/open/v1/*)
 *
 * Hỗ trợ đầy đủ:
 *  - Đồng bộ Sản phẩm, Danh mục, Thương hiệu, Gói Combo Solar (GET /v1/products, /v1/categories, /v1/combos)
 *  - Đồng bộ Tồn kho Realtime theo SKU cho Shopee / TikTok Shop / Lazada / Website (GET /v1/inventory, POST /v1/inventory/check)
 *  - Đẩy Đơn hàng từ Sàn TMĐT & Website thẳng vào Kho ERP có chống trùng Idempotency (POST /v1/orders, GET /v1/orders, POST /v1/orders/:idOrCode/cancel)
 *  - Đồng bộ Khách hàng & Tạo Báo giá từ Website (GET/POST /v1/customers, POST /v1/quotations)
 *  - Tra cứu, Kích hoạt & Gửi phiếu Bảo hành điện tử (GET/POST /v1/warranties/*)
 *  - Cấu hình & Test Webhook HMAC-SHA256 (GET/PUT/POST /v1/webhooks/*)
 *  - Tài liệu thử nghiệm trực tiếp (GET /v1/docs) & đặc tả OpenAPI 3.0 (GET /v1/openapi.json)
 */
const express = require('express');
const crypto = require('crypto');
const pool = require('../config/database');
const openApi = require('../services/openApi.service');

const router = express.Router();

// Khởi tạo bảng Open API khi nạp module
openApi.ensureOpenApiSchema().catch(() => {});

function clientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
    return req.ip || (req.socket && req.socket.remoteAddress) || '';
}

function str(val, maxLen = 300) {
    if (val === undefined || val === null) return '';
    return String(val).trim().slice(0, maxLen);
}

function normalizeVnPhone(raw) {
    let digits = String(raw || '').replace(/\D+/g, '');
    if (!digits) return '';
    if (digits.startsWith('840') && digits.length === 12) digits = '0' + digits.slice(3);
    else if (digits.startsWith('84') && digits.length === 11) digits = '0' + digits.slice(2);
    if (/^0\d{9}$/.test(digits)) return digits;
    return digits.slice(0, 15);
}

function phoneVariants(phone) {
    const clean = normalizeVnPhone(phone);
    if (!clean) return [];
    const set = new Set([clean]);
    if (clean.startsWith('0') && clean.length === 10) {
        set.add('84' + clean.slice(1));
        set.add('840' + clean.slice(1));
    }
    return [...set];
}

function notifyStaff(payload) {
    try {
        const notificationService = require('../services/notification.service');
        notificationService.createNotification(payload);
    } catch (_) {}
}

class ApiError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function sendApiError(res, err, logPrefix = '[OpenAPI Error]') {
    if (err instanceof ApiError) {
        return res.status(err.status).json({
            success: false,
            code: err.code,
            error: err.message
        });
    }
    console.error(logPrefix, err);
    return res.status(500).json({
        success: false,
        code: 'INTERNAL_ERROR',
        error: 'Lỗi máy chủ nội bộ, vui lòng thử lại sau ít giây.'
    });
}

function extractRawApiKey(req) {
    const headerKey = req.headers['x-api-key'] || req.headers['x-sungo-api-key'];
    if (typeof headerKey === 'string' && headerKey.trim()) return headerKey.trim();

    const auth = req.headers['authorization'] || req.headers['Authorization'];
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
        return auth.slice(7).trim();
    }
    if (typeof req.query.api_key === 'string' && req.query.api_key.trim()) {
        return req.query.api_key.trim();
    }
    return '';
}

function requireOpenApiKey(requiredScope = null) {
    return async (req, res, next) => {
        try {
            const rawKey = extractRawApiKey(req);
            if (!rawKey) {
                throw new ApiError(
                    401,
                    'MISSING_API_KEY',
                    'Thiếu khóa xác thực API! Vui lòng truyền header "X-API-Key: sgk_live_..." hoặc "Authorization: Bearer sgk_live_...".'
                );
            }

            const keyRow = await openApi.authenticateApiKey(rawKey);
            if (!keyRow) {
                throw new ApiError(401, 'INVALID_API_KEY', 'Khóa API không tồn tại hoặc không hợp lệ.');
            }
            if (!keyRow.is_active) {
                throw new ApiError(403, 'API_KEY_DISABLED', 'Khóa API này đang tạm khóa bởi Quản trị viên ERP.');
            }

            // Kiểm tra Origin nếu cấu hình giới hạn domain cụ thể (chỉ áp dụng khi request gửi kèm Origin trình duyệt)
            const reqOrigin = req.headers.origin;
            const allowedStr = String(keyRow.allowed_origins || '*').trim();
            if (reqOrigin && allowedStr && allowedStr !== '*') {
                const allowedList = allowedStr.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
                if (allowedList.length > 0 && !allowedList.includes(reqOrigin.toLowerCase())) {
                    throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', `Tên miền "${reqOrigin}" chưa được cấp phép cho API Key này.`);
                }
            }

            // Kiểm tra Rate Limit theo từng Key
            const rl = openApi.checkRateLimit(keyRow.id, keyRow.rate_limit_per_min);
            res.setHeader('X-RateLimit-Limit', String(rl.limit));
            res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
            res.setHeader('X-RateLimit-Reset', String(rl.resetSeconds));
            if (!rl.allowed) {
                openApi.recordKeyUsageAsync(keyRow.id, clientIp(req), req.method, req.originalUrl, 429);
                throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', `Vượt giới hạn ${rl.limit} yêu cầu/phút. Vui lòng thử lại sau ${rl.resetSeconds} giây.`);
            }

            // Kiểm tra Scope
            const scopes = Array.isArray(keyRow.scopes) ? keyRow.scopes : [];
            if (requiredScope && !scopes.includes('*') && !scopes.includes(requiredScope)) {
                openApi.recordKeyUsageAsync(keyRow.id, clientIp(req), req.method, req.originalUrl, 403);
                throw new ApiError(403, 'INSUFFICIENT_SCOPE', `Khóa API chưa được cấp quyền "${requiredScope}".`);
            }

            req.apiKey = keyRow;

            res.on('finish', () => {
                openApi.recordKeyUsageAsync(
                    keyRow.id,
                    clientIp(req),
                    req.method,
                    req.originalUrl.split('?')[0],
                    res.statusCode,
                    res.locals.externalRef || null
                );
            });

            return next();
        } catch (err) {
            return sendApiError(res, err, '[OpenAPI Auth]');
        }
    };
}

// =========================================================================
// 0. TÀI LIỆU TÍCH HỢP TRỰC QUAN & ĐẶC TẢ OPENAPI 3.0 (CÔNG KHAI)
// =========================================================================
router.get('/v1/openapi.json', (req, res) => {
    const baseUrl = `${openApi.PUBLIC_ASSET_ORIGIN}/api/open/v1`;
    return res.json({
        openapi: '3.0.3',
        info: {
            title: 'SUNGO ERP Open Commerce & Marketplace API',
            version: '1.0.0',
            description: 'Cổng API chính thức kết nối Website, Sàn TMĐT (Shopee, TikTok Shop, Lazada) và Ứng dụng đối tác với kho vận & bảo hành SUNGO ERP.'
        },
        servers: [{ url: baseUrl, description: 'Production Gateway' }],
        components: {
            securitySchemes: {
                ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
                BearerAuth: { type: 'http', scheme: 'bearer' }
            }
        },
        security: [{ ApiKeyHeader: [] }, { BearerAuth: [] }],
        paths: {
            '/ping': { get: { summary: 'Kiểm tra kết nối & quyền hạn API Key' } },
            '/categories': { get: { summary: 'Danh sách cây Danh mục sản phẩm' } },
            '/brands': { get: { summary: 'Danh sách Thương hiệu đang kinh doanh' } },
            '/products': { get: { summary: 'Danh sách Sản phẩm (lọc theo SKU, danh mục, từ khóa, phân trang)' } },
            '/products/{idOrSku}': { get: { summary: 'Chi tiết 1 Sản phẩm theo ID hoặc mã SKU' } },
            '/combos': { get: { summary: 'Danh sách Gói Combo Điện Mặt Trời trọn bộ' } },
            '/inventory': { get: { summary: 'Đồng bộ tồn kho nhanh theo danh sách SKU (cho Sàn TMĐT & Web)' } },
            '/inventory/check': { post: { summary: 'Kiểm tra khả năng đáp ứng tồn kho cho giỏ hàng' } },
            '/orders': {
                get: { summary: 'Danh sách Đơn hàng đã đẩy qua API' },
                post: { summary: 'Tạo Đơn hàng mới từ Sàn TMĐT / Website (hỗ trợ chống trùng external_order_id)' }
            },
            '/orders/{idOrCode}': { get: { summary: 'Tra cứu trạng thái vận chuyển & mã Serial xuất kho của Đơn hàng' } },
            '/orders/{idOrCode}/cancel': { post: { summary: 'Hủy đơn hàng khi kho chưa xuất (PENDING)' } },
            '/customers/lookup': { get: { summary: 'Tra cứu khách hàng theo Số điện thoại' } },
            '/customers': { post: { summary: 'Đồng bộ / Tạo hồ sơ khách hàng mới' } },
            '/quotations': { post: { summary: 'Tạo Báo giá Điện Mặt Trời từ Website đẩy về ERP' } },
            '/quotations/{idOrCode}': { get: { summary: 'Xem chi tiết Báo giá' } },
            '/warranties/lookup': { get: { summary: 'Tra cứu thời hạn Bảo hành điện tử theo Serial hoặc SĐT' } },
            '/warranties/activate': { post: { summary: 'Kích hoạt Bảo hành điện tử theo mã Serial' } },
            '/warranties/claims': { post: { summary: 'Gửi phiếu yêu cầu hỗ trợ kỹ thuật / bảo hành' } },
            '/webhooks': {
                get: { summary: 'Xem cấu hình Webhook hiện tại' },
                put: { summary: 'Cập nhật Webhook URL nhận sự kiện tồn kho & đơn hàng' }
            },
            '/webhooks/test': { post: { summary: 'Bắn thử 1 sự kiện Webhook ký HMAC-SHA256' } }
        }
    });
});

router.get(['/', '/docs', '/v1', '/v1/docs'], (req, res) => {
    const baseUrl = `${openApi.PUBLIC_ASSET_ORIGIN}/api/open/v1`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(`<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>SUNGO ERP – Tài Liệu Open API v1 (Sàn TMĐT & Website)</title>
<style>
  :root { --forest:#08664b; --ink:#0c241d; --bg:#f4f7f5; --card:#ffffff; --border:#dde5e1; --muted:#5c6f68; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.55; }
  header { background:linear-gradient(135deg,#064e3b,#08664b); color:#fff; padding:28px 20px; }
  .wrap { max-width:1060px; margin:0 auto; padding:0 16px; }
  h1 { margin:0 0 6px; font-size:24px; }
  .sub { opacity:0.9; font-size:14.5px; }
  .bar { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:16px; margin:-18px auto 22px; display:flex; gap:10px; flex-wrap:wrap; align-items:center; box-shadow:0 8px 24px rgba(12,36,29,0.06); }
  .bar input { flex:1; min-width:260px; height:42px; padding:0 12px; border:1px solid #cbd5e1; border-radius:10px; font-family:monospace; font-size:13.5px; }
  .btn { height:42px; padding:0 16px; border:none; border-radius:10px; background:var(--forest); color:#fff; font-weight:700; cursor:pointer; font-size:13.5px; }
  .btn.sec { background:#e6f4ef; color:var(--forest); }
  .grid { display:grid; grid-template-columns:1fr; gap:14px; padding-bottom:40px; }
  .ep { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:16px; }
  .ep-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px; }
  .badge { font-size:11.5px; font-weight:800; padding:4px 9px; border-radius:6px; font-family:monospace; }
  .GET { background:#dcfce7; color:#166534; }
  .POST { background:#dbeafe; color:#1e40af; }
  .PUT { background:#fef3c7; color:#92400e; }
  code.path { font-size:14px; font-weight:700; color:var(--ink); }
  pre { background:#0f172a; color:#e2e8f0; padding:12px; border-radius:10px; overflow-x:auto; font-size:12.5px; margin:8px 0 0; }
  .out { margin-top:10px; display:none; }
  .pill { display:inline-block; background:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; font-size:12px; font-weight:700; padding:3px 9px; border-radius:999px; margin-right:6px; }
</style>
</head>
<body>
<header>
  <div class="wrap">
    <h1>⚡ SUNGO ERP — Cổng Open API v1 (Sàn TMĐT & Website)</h1>
    <div class="sub">Base URL: <b>${baseUrl}</b> • Đặc tả Postman/OpenAPI: <a href="${baseUrl}/openapi.json" style="color:#fde68a">${baseUrl}/openapi.json</a></div>
  </div>
</header>
<div class="wrap">
  <div class="bar">
    <b>🔑 API Key:</b>
    <input id="apiKey" type="password" placeholder="Dán mã sgk_live_... vào đây để bấm Test trực tiếp" />
    <button class="btn sec" onclick="const i=document.getElementById('apiKey');i.type=i.type==='password'?'text':'password'">Hiện/Ẩn</button>
    <button class="btn" onclick="runTest('GET','/ping','out-ping')">Kiểm tra Kết nối (/ping)</button>
    <div id="out-ping" class="out" style="width:100%"></div>
  </div>

  <div class="grid">
    <div class="ep">
      <div class="ep-head"><span class="badge GET">GET</span><code class="path">/products?page=1&limit=50&search=&category_id=&in_stock=true&skus=SP001,SP002</code><button class="btn sec" style="margin-left:auto" onclick="runTest('GET','/products?limit=3','out-prod')">Chạy thử</button></div>
      <div>Đồng bộ danh mục sản phẩm, hình ảnh chuẩn HTTPS, thông số kỹ thuật, file PDF Datasheet, tồn kho & bảng giá (đã khóa cứng giá vốn nội bộ).</div>
      <div id="out-prod" class="out"></div>
    </div>

    <div class="ep">
      <div class="ep-head"><span class="badge GET">GET</span><code class="path">/products/:idOrSku</code><span class="badge GET">GET</span><code class="path">/categories</code><span class="badge GET">GET</span><code class="path">/combos</code><button class="btn sec" style="margin-left:auto" onclick="runTest('GET','/categories','out-cat')">Thử /categories</button></div>
      <div>Tra cứu chi tiết sản phẩm theo <b>mã SKU</b> (VD: <code>/products/SP0033</code>) hoặc ID số; lấy cây danh mục 3 cấp & các gói Combo Điện Mặt Trời trọn bộ.</div>
      <div id="out-cat" class="out"></div>
    </div>

    <div class="ep">
      <div class="ep-head"><span class="badge GET">GET</span><code class="path">/inventory?skus=SP0033,SP0165&page=1&limit=200</code><span class="badge POST">POST</span><code class="path">/inventory/check</code><button class="btn sec" style="margin-left:auto" onclick="runTest('GET','/inventory?limit=5','out-inv')">Thử /inventory</button></div>
      <div>Feed đồng bộ nhanh số lượng tồn kho theo mã SKU mỗi 1–5 phút cho Shopee, TikTok Shop, Lazada và Website.</div>
      <div id="out-inv" class="out"></div>
    </div>

    <div class="ep">
      <div class="ep-head"><span class="badge POST">POST</span><code class="path">/orders</code><span class="pill">Idempotent chống trùng đơn</span></div>
      <div>Đẩy đơn hàng từ Sàn TMĐT / Website thẳng vào kho SUNGO ERP (tự động gắn nhân viên phụ trách theo API Key & báo chuông kho vận).</div>
      <pre>{
  "source_channel": "SHOPEE",
  "external_order_id": "261205ABCXYZ",
  "recipient_name": "Nguyễn Văn A",
  "recipient_phone": "0901234567",
  "recipient_address": "123 Nguyễn Văn Linh, Q.7, TP.HCM",
  "payment_method": "COD",
  "shipping_fee": 35000,
  "discount_amount": 0,
  "paid_amount": 0,
  "delivery_company": "SPX Express",
  "shipping_note": "Mã vận đơn: SPXVN06889911",
  "notes": "Giao giờ hành chính",
  "items": [
    { "sku": "SP0033", "quantity": 2, "unit_price": 25000 }
  ]
}</pre>
    </div>

    <div class="ep">
      <div class="ep-head"><span class="badge GET">GET</span><code class="path">/orders?status=ALL&source_channel=&page=1</code><span class="badge GET">GET</span><code class="path">/orders/:idOrCode</code><span class="badge POST">POST</span><code class="path">/orders/:idOrCode/cancel</code></div>
      <div>Tra cứu tiến độ xuất kho, nhà xe / mã vận đơn, ảnh biên bản giao hàng và danh sách <b>mã Serial bảo hành</b> kho đã quét xuất cho đơn hàng (tra cứu được bằng cả <code>order_code</code> hoặc <code>external_order_id</code> của Sàn).</div>
    </div>

    <div class="ep">
      <div class="ep-head"><span class="badge GET">GET</span><code class="path">/warranties/lookup?q=SERIAL_HOAC_SDT</code><span class="badge POST">POST</span><code class="path">/warranties/activate</code><span class="badge POST">POST</span><code class="path">/warranties/claims</code></div>
      <div>Tích hợp cổng Tra cứu, Kích hoạt bảo hành điện tử và Gửi phiếu báo sự cố trực tiếp ngay trên Website vệ tinh.</div>
    </div>

    <div class="ep">
      <div class="ep-head"><span class="badge POST">POST</span><code class="path">/quotations</code><span class="badge POST">POST</span><code class="path">/customers</code><span class="badge PUT">PUT</span><code class="path">/webhooks</code></div>
      <div>Đẩy yêu cầu Báo giá Điện Mặt Trời từ công cụ tính công suất trên Website về ERP và đăng ký Webhook nhận thông báo trạng thái đơn hàng ký <code>X-Sungo-Signature</code> (HMAC-SHA256).</div>
    </div>
  </div>
</div>
<script>
const BASE = ${JSON.stringify(baseUrl)};
async function runTest(method, path, outId) {
  const key = document.getElementById('apiKey').value.trim();
  const box = document.getElementById(outId);
  box.style.display = 'block';
  if (!key) { box.innerHTML = '<pre style="color:#fca5a5">Vui lòng dán mã API Key vào ô phía trên trước khi bấm thử!</pre>'; return; }
  box.innerHTML = '<pre>Đang gọi ' + method + ' ' + path + ' ...</pre>';
  try {
    const r = await fetch(BASE + path, { method, headers: { 'X-API-Key': key } });
    const j = await r.json();
    box.innerHTML = '<pre>' + JSON.stringify(j, null, 2) + '</pre>';
  } catch (e) {
    box.innerHTML = '<pre style="color:#fca5a5">' + e.message + '</pre>';
  }
}
</script>
</body>
</html>`);
});

// =========================================================================
// 1. KIỂM TRA KẾT NỐI & THÔNG TIN API KEY
// =========================================================================
router.get('/v1/ping', requireOpenApiKey(), (req, res) => {
    const k = req.apiKey;
    return res.json({
        success: true,
        message: 'Kết nối SUNGO ERP Open API v1 thành công!',
        server_time: new Date().toISOString(),
        key_info: {
            key_name: k.key_name,
            key_prefix: k.key_prefix,
            owner_user_id: k.owner_user_id,
            owner_username: k.owner_username,
            owner_full_name: k.owner_full_name,
            scopes: k.scopes,
            price_policy: k.price_policy,
            expose_exact_stock: k.expose_exact_stock,
            rate_limit_per_min: k.rate_limit_per_min
        }
    });
});

// =========================================================================
// 2. DANH MỤC, THƯƠNG HIỆU, SẢN PHẨM & COMBO SOLAR
// =========================================================================
router.get('/v1/categories', requireOpenApiKey('products:read'), async (req, res) => {
    try {
        const [catRes, prodRes] = await Promise.all([
            pool.query('SELECT id, name, parent_id, icon, color, sort_order FROM categories ORDER BY sort_order ASC, id ASC'),
            pool.query('SELECT id, category, category_id, category_ids FROM products WHERE retail_price IS NOT NULL')
        ]);
        const categories = catRes.rows;
        const products = prodRes.rows;

        const countByCat = new Map();
        for (const p of products) {
            const ids = new Set();
            if (Array.isArray(p.category_ids)) p.category_ids.forEach(id => { if (Number(id)) ids.add(Number(id)); });
            if (Number(p.category_id)) ids.add(Number(p.category_id));
            for (const cid of ids) countByCat.set(cid, (countByCat.get(cid) || 0) + 1);
        }

        const getSubtreeIds = (rootId) => {
            const out = [rootId];
            categories.filter(c => c.parent_id === rootId).forEach(ch => out.push(...getSubtreeIds(ch.id)));
            return out;
        };

        const enriched = categories.map(c => {
            const branch = getSubtreeIds(c.id);
            const total = branch.reduce((acc, bid) => acc + (countByCat.get(bid) || 0), 0);
            return {
                id: c.id,
                name: c.name,
                parent_id: c.parent_id || null,
                product_count: total
            };
        });

        const tree = enriched
            .filter(c => !c.parent_id)
            .map(root => ({
                ...root,
                children: enriched
                    .filter(l2 => l2.parent_id === root.id)
                    .map(l2 => ({
                        ...l2,
                        children: enriched.filter(l3 => l3.parent_id === l2.id)
                    }))
            }));

        return res.json({
            success: true,
            total_products: products.length,
            categories: enriched,
            category_tree: tree
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Categories]');
    }
});

router.get('/v1/brands', requireOpenApiKey('products:read'), async (req, res) => {
    try {
        const r = await pool.query(`
            SELECT TRIM(brand) AS brand, COUNT(*)::int AS product_count
            FROM products
            WHERE brand IS NOT NULL AND TRIM(brand) <> '' AND retail_price IS NOT NULL
            GROUP BY TRIM(brand)
            ORDER BY product_count DESC, TRIM(brand) ASC
        `);
        return res.json({ success: true, brands: r.rows });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Brands]');
    }
});

const SAFE_PRODUCT_SELECT = `
    p.id, p.sku, p.product_name, p.category, p.category_id, p.category_ids, p.brand,
    p.image_url, p.gallery, p.desc_images, p.unit, p.vat_rate,
    p.short_desc, p.description, p.doc_datasheet, p.doc_manual, p.doc_catalog, p.doc_cocq,
    p.stock_qty, p.retail_price, p.price_2, p.price_3, p.price_4, p.price_5, p.price_6
`;

router.get('/v1/products', requireOpenApiKey('products:read'), async (req, res) => {
    try {
        const {
            page = 1,
            limit = 50,
            search,
            q,
            category_id,
            category,
            brand,
            in_stock,
            skus,
            ids,
            sort
        } = req.query;

        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
        const offset = (pageNum - 1) * limitNum;

        const conds = ['p.retail_price IS NOT NULL'];
        const params = [];

        if (skus) {
            const skuList = String(skus).split(',').map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 200);
            if (skuList.length > 0) {
                params.push(skuList);
                conds.push(`UPPER(TRIM(COALESCE(p.sku, ''))) = ANY($${params.length}::text[])`);
            }
        }

        if (ids) {
            const idList = String(ids).split(',').map(s => parseInt(s.trim(), 10)).filter(n => n > 0).slice(0, 200);
            if (idList.length > 0) {
                params.push(idList);
                conds.push(`p.id = ANY($${params.length}::int[])`);
            }
        }

        if (category_id && parseInt(category_id, 10) > 0) {
            const rootId = parseInt(category_id, 10);
            const allCats = (await pool.query('SELECT id, name, parent_id FROM categories')).rows;
            const collectIds = (cid) => {
                const arr = [cid];
                allCats.filter(c => c.parent_id === cid).forEach(ch => arr.push(...collectIds(ch.id)));
                return arr;
            };
            const branchIds = collectIds(rootId);
            const branchNames = allCats.filter(c => branchIds.includes(c.id)).map(c => c.name);
            params.push(branchIds);
            const pIds = `$${params.length}`;
            params.push(branchNames);
            const pNames = `$${params.length}`;
            conds.push(`(p.category_id = ANY(${pIds}::int[]) OR p.category_ids && ${pIds}::int[] OR p.category = ANY(${pNames}::text[]))`);
        } else if (category) {
            params.push(str(category, 120));
            conds.push(`LOWER(TRIM(COALESCE(p.category, ''))) = LOWER(TRIM($${params.length}))`);
        }

        if (brand) {
            params.push(str(brand, 100));
            conds.push(`LOWER(TRIM(COALESCE(p.brand, ''))) = LOWER(TRIM($${params.length}))`);
        }

        if (in_stock === 'true' || in_stock === '1') {
            conds.push('COALESCE(p.stock_qty, 0) > 0');
        } else if (in_stock === 'false' || in_stock === '0') {
            conds.push('COALESCE(p.stock_qty, 0) <= 0');
        }

        const keywordRaw = str(search || q, 150);
        if (keywordRaw) {
            const kws = keywordRaw.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
            for (const kw of kws) {
                params.push(`%${kw}%`);
                conds.push(`unaccent(lower(p.product_name || ' ' || COALESCE(p.sku, '') || ' ' || COALESCE(p.brand, '') || ' ' || COALESCE(p.category, ''))) LIKE unaccent(lower($${params.length}))`);
            }
        }

        const whereSql = `WHERE ${conds.join(' AND ')}`;
        let orderSql = 'ORDER BY p.id DESC';
        if (sort === 'price_asc') orderSql = 'ORDER BY p.retail_price ASC, p.id DESC';
        else if (sort === 'price_desc') orderSql = 'ORDER BY p.retail_price DESC, p.id DESC';
        else if (sort === 'stock_desc') orderSql = 'ORDER BY COALESCE(p.stock_qty, 0) DESC, p.id DESC';
        else if (sort === 'name_asc') orderSql = 'ORDER BY p.product_name ASC';

        const [countRes, rowsRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS total FROM products p ${whereSql}`, params),
            pool.query(`SELECT ${SAFE_PRODUCT_SELECT} FROM products p ${whereSql} ${orderSql} LIMIT ${limitNum} OFFSET ${offset}`, params)
        ]);

        const total = countRes.rows[0]?.total || 0;
        const products = rowsRes.rows.map(r => openApi.formatOpenProduct(r, req.apiKey));

        return res.json({
            success: true,
            products,
            pagination: {
                total,
                page: pageNum,
                limit: limitNum,
                total_pages: Math.ceil(total / limitNum)
            }
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Products]');
    }
});

router.get('/v1/products/:idOrSku', requireOpenApiKey('products:read'), async (req, res) => {
    try {
        const raw = str(req.params.idOrSku, 100);
        if (!raw) throw new ApiError(400, 'INVALID_PARAM', 'Thiếu ID hoặc mã SKU sản phẩm.');

        let p = null;
        const skuTry = await pool.query(
            `SELECT ${SAFE_PRODUCT_SELECT} FROM products p WHERE UPPER(TRIM(COALESCE(p.sku, ''))) = UPPER($1) AND p.retail_price IS NOT NULL LIMIT 1`,
            [raw]
        );
        if (skuTry.rows[0]) {
            p = skuTry.rows[0];
        } else if (/^\d+$/.test(raw)) {
            const idTry = await pool.query(
                `SELECT ${SAFE_PRODUCT_SELECT} FROM products p WHERE p.id = $1 AND p.retail_price IS NOT NULL LIMIT 1`,
                [parseInt(raw, 10)]
            );
            p = idTry.rows[0] || null;
        }

        if (!p) throw new ApiError(404, 'PRODUCT_NOT_FOUND', `Không tìm thấy sản phẩm khớp với "${raw}".`);

        return res.json({
            success: true,
            product: openApi.formatOpenProduct(p, req.apiKey)
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Product Detail]');
    }
});

router.get('/v1/combos', requireOpenApiKey('products:read'), async (req, res) => {
    try {
        const prodRes = await pool.query(`SELECT ${SAFE_PRODUCT_SELECT} FROM products p WHERE p.retail_price IS NOT NULL`);
        const byId = new Map();
        const bySku = new Map();
        prodRes.rows.forEach(p => {
            byId.set(Number(p.id), p);
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
        });

        let rawCombos = [];
        try {
            await pool.query('ALTER TABLE boq_combo_templates ADD COLUMN IF NOT EXISTS share_to_shop BOOLEAN NOT NULL DEFAULT FALSE').catch(() => {});
            const cRes = await pool.query(`
                SELECT id, combo_code, title, subtitle, system_type, badge_label,
                       system_kwp, monthly_bill_suggest, warranty_years, phase_type, items
                FROM boq_combo_templates
                WHERE is_active = TRUE AND COALESCE(share_to_shop, FALSE) = TRUE
                ORDER BY is_priority DESC, sort_order ASC, id DESC
                LIMIT 50
            `);
            rawCombos = cRes.rows;
        } catch (_) {}

        const combos = rawCombos.map(c => {
            const items = [];
            let totalRetail = 0;
            for (const it of (Array.isArray(c.items) ? c.items : [])) {
                const qty = Math.max(1, Math.round(Number(it.quantity || it.qty) || 1));
                const p = (it.product_id && byId.get(Number(it.product_id)))
                    || (it.sku && bySku.get(String(it.sku).trim().toUpperCase()));
                if (!p) continue;
                const formatted = openApi.formatOpenProduct(p, req.apiKey);
                const lineTotal = formatted.retail_price * qty;
                totalRetail += lineTotal;
                items.push({
                    product_id: formatted.id,
                    sku: formatted.sku,
                    product_name: formatted.product_name,
                    unit: formatted.unit,
                    image_url: formatted.image_url,
                    quantity: qty,
                    retail_price: formatted.retail_price,
                    line_total: lineTotal
                });
            }
            return {
                id: c.id,
                combo_code: c.combo_code || `COMBO-${c.id}`,
                title: c.title,
                subtitle: c.subtitle || '',
                system_type: c.system_type || 'HYBRID',
                system_kwp: Number(c.system_kwp) || 0,
                monthly_bill_suggest: Number(c.monthly_bill_suggest) || 0,
                warranty_years: Number(c.warranty_years) || 5,
                phase_type: c.phase_type || '1_PHASE',
                total_retail_price: totalRetail,
                items
            };
        }).filter(c => c.items.length > 0);

        return res.json({ success: true, combos });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Combos]');
    }
});

// =========================================================================
// 3. TỒN KHO REALTIME CHO SÀN TMĐT (SHOPEE / TIKTOK / LAZADA) & WEBSITE
// =========================================================================
router.get('/v1/inventory', requireOpenApiKey('inventory:read'), async (req, res) => {
    try {
        const { skus, page = 1, limit = 500 } = req.query;
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(1000, Math.max(1, parseInt(limit, 10) || 500));
        const offset = (pageNum - 1) * limitNum;

        const conds = ['retail_price IS NOT NULL'];
        const params = [];
        if (skus) {
            const list = String(skus).split(',').map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 500);
            if (list.length > 0) {
                params.push(list);
                conds.push(`UPPER(TRIM(COALESCE(sku, ''))) = ANY($${params.length}::text[])`);
            }
        }

        const whereSql = `WHERE ${conds.join(' AND ')}`;
        const [countRes, rowsRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS total FROM products ${whereSql}`, params),
            pool.query(
                `SELECT id, sku, product_name, unit, stock_qty, retail_price
                 FROM products ${whereSql}
                 ORDER BY id ASC
                 LIMIT ${limitNum} OFFSET ${offset}`,
                params
            )
        ]);

        const exposeExact = req.apiKey.expose_exact_stock !== false;
        const inventory = rowsRes.rows.map(r => {
            const qty = Math.max(0, Math.round(Number(r.stock_qty) || 0));
            return {
                product_id: r.id,
                sku: r.sku || '',
                product_name: r.product_name || '',
                unit: r.unit || 'Bộ',
                in_stock: qty > 0,
                stock_qty: exposeExact ? qty : (qty > 0 ? 1 : 0),
                retail_price: Math.max(0, Math.round(Number(r.retail_price) || 0))
            };
        });

        return res.json({
            success: true,
            synced_at: new Date().toISOString(),
            inventory,
            pagination: {
                total: countRes.rows[0]?.total || 0,
                page: pageNum,
                limit: limitNum
            }
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Inventory]');
    }
});

router.post('/v1/inventory/check', requireOpenApiKey('inventory:read'), async (req, res) => {
    try {
        const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
        if (items.length === 0 || items.length > 100) {
            throw new ApiError(400, 'INVALID_ITEMS', 'Vui lòng gửi mảng items (1–100 dòng) gồm sku hoặc product_id và quantity.');
        }

        const skus = items.map(i => str(i.sku, 80).toUpperCase()).filter(Boolean);
        const ids = items.map(i => parseInt(i.product_id, 10)).filter(n => n > 0);

        const prodRes = await pool.query(
            `SELECT id, sku, product_name, stock_qty, retail_price
             FROM products
             WHERE (UPPER(TRIM(COALESCE(sku, ''))) = ANY($1::text[]) OR id = ANY($2::int[]))`,
            [skus, ids]
        );
        const bySku = new Map();
        const byId = new Map();
        prodRes.rows.forEach(p => {
            byId.set(Number(p.id), p);
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
        });

        let allAvailable = true;
        const results = items.map(it => {
            const reqQty = Math.max(1, parseInt(it.quantity, 10) || 1);
            const p = (it.sku && bySku.get(String(it.sku).trim().toUpperCase()))
                || (it.product_id && byId.get(parseInt(it.product_id, 10)));
            if (!p) {
                allAvailable = false;
                return { sku: it.sku || null, product_id: it.product_id || null, found: false, available: false, requested_qty: reqQty, available_qty: 0 };
            }
            const availQty = Math.max(0, Math.round(Number(p.stock_qty) || 0));
            const ok = availQty >= reqQty;
            if (!ok) allAvailable = false;
            return {
                product_id: p.id,
                sku: p.sku,
                product_name: p.product_name,
                found: true,
                available: ok,
                requested_qty: reqQty,
                available_qty: req.apiKey.expose_exact_stock !== false ? availQty : (ok ? reqQty : 0),
                retail_price: Math.max(0, Math.round(Number(p.retail_price) || 0))
            };
        });

        return res.json({ success: true, all_available: allAvailable, items: results });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Inventory Check]');
    }
});

// =========================================================================
// 4. ĐỒNG BỘ ĐƠN HÀNG (SÀN TMĐT SHOPEE / TIKTOK / LAZADA & WEBSITE -> ERP)
// =========================================================================
function formatOpenOrderDto(o, items) {
    const total = Math.round(Number(o.total_amount) || 0);
    const paid = Math.round(Number(o.paid_amount) || 0);
    return {
        order_id: o.id,
        order_code: o.order_code,
        external_channel: o.external_channel || null,
        external_order_id: o.external_order_id || null,
        status: o.status,
        payment_method: o.payment_method,
        subtotal_amount: Math.round(Number(o.subtotal_amount) || total),
        shipping_fee: Math.round(Number(o.shipping_fee) || 0),
        discount_amount: Math.round(Number(o.discount_amount) || 0),
        total_amount: total,
        paid_amount: paid,
        remaining_amount: Math.max(0, total - paid),
        recipient: {
            name: o.recipient_name || o.customer_name || '',
            phone: o.recipient_phone || o.customer_phone || '',
            address: o.customer_address || ''
        },
        fulfillment: {
            warehouse_dispatch_confirmed: Boolean(o.warehouse_dispatch_confirmed),
            warehouse_dispatched_at: o.warehouse_dispatched_at || null,
            delivery_company: o.delivery_company || '',
            carrier_address: o.carrier_address || '',
            driver_name: o.driver_name || '',
            license_plate: o.license_plate || o.vehicle_plate || '',
            shipping_note: o.shipping_note || ''
        },
        notes: o.notes || '',
        cancel_reason: o.cancel_reason || null,
        created_at: o.created_at,
        items: (items || []).map(it => ({
            product_id: it.product_id,
            sku: it.sku || '',
            product_name: it.product_name || '',
            quantity: Number(it.quantity) || 1,
            unit_price: Math.round(Number(it.price) || 0),
            line_total: Math.round(Number(it.total) || 0),
            serial_number: it.serial_number || null
        }))
    };
}

router.post('/v1/orders', requireOpenApiKey('orders:write'), async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        const b = req.body || {};
        const rawItems = Array.isArray(b.items) ? b.items : [];
        if (rawItems.length === 0 || rawItems.length > 100) {
            throw new ApiError(400, 'INVALID_ITEMS', 'Đơn hàng phải có từ 1 đến 100 dòng sản phẩm (items).');
        }

        const recipientName = str(b.recipient_name || b.customer_name, 150);
        const recipientPhone = normalizeVnPhone(b.recipient_phone || b.customer_phone);
        const recipientAddress = str(b.recipient_address || b.customer_address, 500);
        if (recipientName.length < 2) throw new ApiError(400, 'INVALID_RECIPIENT', 'Vui lòng cung cấp recipient_name.');
        if (!recipientPhone || recipientPhone.length < 9) throw new ApiError(400, 'INVALID_PHONE', 'Số điện thoại người nhận không hợp lệ.');
        if (recipientAddress.length < 4) throw new ApiError(400, 'INVALID_ADDRESS', 'Vui lòng cung cấp địa chỉ giao hàng (recipient_address).');

        const sourceChannel = str(b.source_channel || 'WEBSITE', 50).toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'WEBSITE';
        const externalOrderId = str(b.external_order_id || req.headers['x-idempotency-key'], 120) || null;
        res.locals.externalRef = externalOrderId;

        // 1. Kiểm tra chống trùng Idempotency nếu truyền external_order_id
        if (externalOrderId) {
            const dupCheck = await client.query(
                `SELECT * FROM orders
                 WHERE UPPER(COALESCE(external_channel, '')) = $1 AND external_order_id = $2
                 LIMIT 1`,
                [sourceChannel, externalOrderId]
            );
            if (dupCheck.rows[0]) {
                const existingOrder = dupCheck.rows[0];
                const existingItems = await client.query(
                    `SELECT product_id, sku, product_name, quantity, price, total, serial_number
                     FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
                    [existingOrder.id]
                );
                return res.status(200).json({
                    success: true,
                    idempotent_replay: true,
                    message: 'Đơn hàng Sàn/Web này đã tồn tại trên ERP (chống tạo trùng tự động).',
                    order: formatOpenOrderDto(existingOrder, existingItems.rows)
                });
            }
        }

        await client.query('BEGIN');
        inTx = true;

        const skus = rawItems.map(i => str(i.sku, 80).toUpperCase()).filter(Boolean);
        const pids = rawItems.map(i => parseInt(i.product_id, 10)).filter(n => n > 0);
        const prodRes = await client.query(
            `SELECT id, sku, product_name, retail_price,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price
             FROM products
             WHERE UPPER(TRIM(COALESCE(sku, ''))) = ANY($1::text[]) OR id = ANY($2::int[])`,
            [skus, pids]
        );
        const bySku = new Map();
        const byId = new Map();
        prodRes.rows.forEach(p => {
            byId.set(Number(p.id), p);
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
        });

        let subtotalAmount = 0;
        let totalCogs = 0;
        const verifiedItems = [];

        for (const it of rawItems) {
            const p = (it.sku && bySku.get(String(it.sku).trim().toUpperCase()))
                || (it.product_id && byId.get(parseInt(it.product_id, 10)));
            if (!p) {
                throw new ApiError(400, 'SKU_NOT_FOUND', `Không tìm thấy sản phẩm khớp với SKU/ID: "${it.sku || it.product_id}".`);
            }
            const qty = Math.min(10000, Math.max(1, parseInt(it.quantity, 10) || 1));
            const defaultRetail = Math.max(0, Math.round(Number(p.retail_price) || 0));
            // Cho phép Sàn TMĐT truyền giá chốt thực tế trên đơn Sàn (unit_price), mặc định lấy retail_price của ERP
            const unitPrice = (it.unit_price !== undefined && it.unit_price !== null && Number(it.unit_price) >= 0)
                ? Math.round(Number(it.unit_price))
                : defaultRetail;

            const lineTotal = unitPrice * qty;
            const unitCost = Math.max(0, Math.round(Number(p.import_price) || 0));
            subtotalAmount += lineTotal;
            totalCogs += unitCost * qty;

            verifiedItems.push({
                product_id: p.id,
                sku: p.sku || '',
                product_name: p.product_name || '',
                quantity: qty,
                price: unitPrice,
                total: lineTotal,
                cost_price: unitCost
            });
        }

        const shippingFee = Math.max(0, Math.round(Number(b.shipping_fee) || 0));
        const discountAmount = Math.max(0, Math.round(Number(b.discount_amount) || 0));
        const totalAmount = Math.max(0, subtotalAmount + shippingFee - discountAmount);
        const paidAmount = Math.min(totalAmount, Math.max(0, Math.round(Number(b.paid_amount) || 0)));
        const grossProfit = Math.round((subtotalAmount - discountAmount) - totalCogs);

        const allowedMethods = ['COD', 'BANK_TRANSFER', 'VIETQR', 'MARKETPLACE_ESCROW', 'PAID'];
        const rawMethod = str(b.payment_method || 'COD', 30).toUpperCase();
        const paymentMethod = allowedMethods.includes(rawMethod) ? rawMethod : 'COD';

        // Gắn hoặc tạo khách hàng theo SĐT trong CRM
        let customerId = null;
        const custLookup = await client.query(
            `SELECT id FROM customers WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[]) ORDER BY id ASC LIMIT 1`,
            [phoneVariants(recipientPhone)]
        );
        if (custLookup.rows[0]) {
            customerId = custLookup.rows[0].id;
        } else {
            const custCode = 'KHS' + Date.now().toString().slice(-6) + crypto.randomInt(100, 999);
            const newCust = await client.query(
                `INSERT INTO customers (customer_code, name, full_name, phone, address, tier, vip_level, portal_status)
                 VALUES ($1, $2, $3, $4, $5, 1, 1, 'none')
                 RETURNING id`,
                [custCode, recipientName, recipientName, recipientPhone, recipientAddress]
            );
            customerId = newCust.rows[0].id;
        }

        const prefixMap = { SHOPEE: 'DH-SPE-', TIKTOK: 'DH-TTS-', TIKTOK_SHOP: 'DH-TTS-', LAZADA: 'DH-LZD-', WEBSITE: 'DH-WEB-' };
        const codePrefix = prefixMap[sourceChannel] || 'DH-API-';
        const orderCode = codePrefix + crypto.randomInt(100000000, 999999999);

        const deliveryCompany = str(b.delivery_company, 150) || null;
        const shippingNote = str(b.shipping_note || b.tracking_code, 300) || null;
        const ownerLabel = req.apiKey.owner_username || req.apiKey.key_name;
        const orderNote = [
            `[${sourceChannel}${externalOrderId ? ' #' + externalOrderId : ''} • API: ${ownerLabel}]`,
            str(b.notes, 800)
        ].filter(Boolean).join(' ');

        const ownerUserId = req.apiKey.owner_user_id ? Number(req.apiKey.owner_user_id) : null;

        // Tách riêng 1-đối-1 toàn bộ 24 tham số SQL để tuyệt đối không xảy ra lỗi ép kiểu PostgreSQL 42P08
        const insOrder = await client.query(
            `INSERT INTO orders (
                order_code, customer_id, customer_name, customer_phone, customer_address,
                recipient_name, recipient_phone, subtotal_amount, shipping_fee, discount_amount,
                total_amount, paid_amount, cost_of_goods, gross_profit, net_profit,
                status, payment_method, delivery_company, shipping_note, notes,
                employee_id, created_by_user_id, external_channel, external_order_id, api_key_id, created_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10,
                $11, $12, $13, $14, $15,
                'PENDING', $16, $17, $18, $19,
                $20, $21, $22, $23, $24, NOW()
            ) RETURNING *`,
            [
                orderCode,
                customerId,
                recipientName,
                recipientPhone,
                recipientAddress,
                recipientName,
                recipientPhone,
                String(subtotalAmount),
                String(shippingFee),
                String(discountAmount),
                totalAmount,
                paidAmount,
                String(Math.round(totalCogs)),
                String(grossProfit),
                String(grossProfit),
                paymentMethod,
                deliveryCompany,
                shippingNote,
                orderNote,
                ownerUserId,
                ownerUserId,
                sourceChannel,
                externalOrderId,
                req.apiKey.id
            ]
        );
        const createdOrder = insOrder.rows[0];

        for (const it of verifiedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [createdOrder.id, it.product_id, it.sku, it.product_name, it.quantity, it.price, it.total, it.cost_price]
            );
        }

        await client.query('COMMIT');
        inTx = false;

        notifyStaff({
            type: 'ORDER',
            title: `📦 Đơn mới từ ${sourceChannel}: ${orderCode}`,
            body: `Khách: ${recipientName} (${recipientPhone}) • ${new Intl.NumberFormat('vi-VN').format(totalAmount)} đ • Phụ trách: ${ownerLabel}`,
            link: `#order-history?order_id=${createdOrder.id}`,
            sender_id: ownerUserId,
            sender_name: `Open API (${ownerLabel})`,
            target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'TRUONG_PHONG_KD', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KE_TOAN'],
            data: { order_id: createdOrder.id, order_code: orderCode, source_channel: sourceChannel, external_order_id: externalOrderId }
        });

        return res.status(201).json({
            success: true,
            idempotent_replay: false,
            message: 'Đã tạo đơn hàng và chuyển sang bộ phận kho vận SUNGO ERP!',
            order: formatOpenOrderDto(createdOrder, verifiedItems)
        });
    } catch (err) {
        if (inTx) await client.query('ROLLBACK').catch(() => {});
        return sendApiError(res, err, '[OpenAPI Create Order]');
    } finally {
        client.release();
    }
});

router.get('/v1/orders', requireOpenApiKey('orders:read'), async (req, res) => {
    try {
        const { status, source_channel, external_order_id, page = 1, limit = 30 } = req.query;
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 30));
        const offset = (pageNum - 1) * limitNum;

        const params = [req.apiKey.id];
        let scopeCond = `api_key_id = $1`;
        if (req.apiKey.owner_user_id) {
            params.push(Number(req.apiKey.owner_user_id));
            scopeCond = `(api_key_id = $1 OR employee_id = $2 OR created_by_user_id = $2)`;
        }

        const conds = [scopeCond];
        if (status && status !== 'ALL') {
            params.push(str(status, 30).toUpperCase());
            conds.push(`UPPER(status) = $${params.length}`);
        }
        if (source_channel) {
            params.push(str(source_channel, 50).toUpperCase());
            conds.push(`UPPER(COALESCE(external_channel, '')) = $${params.length}`);
        }
        if (external_order_id) {
            params.push(str(external_order_id, 120));
            conds.push(`external_order_id = $${params.length}`);
        }

        const whereSql = `WHERE ${conds.join(' AND ')}`;
        const [countRes, ordersRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS total FROM orders ${whereSql}`, params),
            pool.query(`SELECT * FROM orders ${whereSql} ORDER BY id DESC LIMIT ${limitNum} OFFSET ${offset}`, params)
        ]);

        let itemsByOrder = new Map();
        if (ordersRes.rows.length > 0) {
            const oids = ordersRes.rows.map(o => o.id);
            const itRes = await pool.query(
                `SELECT order_id, product_id, sku, product_name, quantity, price, total, serial_number
                 FROM order_items WHERE order_id = ANY($1::int[]) ORDER BY id ASC`,
                [oids]
            );
            itRes.rows.forEach(it => {
                if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
                itemsByOrder.get(it.order_id).push(it);
            });
        }

        return res.json({
            success: true,
            orders: ordersRes.rows.map(o => formatOpenOrderDto(o, itemsByOrder.get(o.id) || [])),
            pagination: {
                total: countRes.rows[0]?.total || 0,
                page: pageNum,
                limit: limitNum
            }
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI List Orders]');
    }
});

async function loadScopedOrder(apiKey, rawIdOrCode) {
    const code = str(rawIdOrCode, 120);
    if (!code) return null;

    const params = [apiKey.id];
    let scopeCond = `api_key_id = $1`;
    if (apiKey.owner_user_id) {
        params.push(Number(apiKey.owner_user_id));
        scopeCond = `(api_key_id = $1 OR employee_id = $2 OR created_by_user_id = $2)`;
    }

    params.push(code);
    const pCode = `$${params.length}`;
    let matchCond = `(order_code = ${pCode} OR external_order_id = ${pCode})`;
    if (/^\d+$/.test(code) && code.length <= 9) {
        params.push(parseInt(code, 10));
        matchCond = `(id = $${params.length} OR order_code = ${pCode} OR external_order_id = ${pCode})`;
    }

    const r = await pool.query(`SELECT * FROM orders WHERE ${scopeCond} AND ${matchCond} ORDER BY id DESC LIMIT 1`, params);
    return r.rows[0] || null;
}

router.get('/v1/orders/:idOrCode', requireOpenApiKey('orders:read'), async (req, res) => {
    try {
        const o = await loadScopedOrder(req.apiKey, req.params.idOrCode);
        if (!o) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng thuộc phạm vi API Key này.');

        const itRes = await pool.query(
            `SELECT product_id, sku, product_name, quantity, price, total, serial_number
             FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
            [o.id]
        );
        return res.json({ success: true, order: formatOpenOrderDto(o, itRes.rows) });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Order Detail]');
    }
});

router.post('/v1/orders/:idOrCode/cancel', requireOpenApiKey('orders:write'), async (req, res) => {
    try {
        const o = await loadScopedOrder(req.apiKey, req.params.idOrCode);
        if (!o) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn hàng cần hủy.');
        if (o.status === 'CANCELLED') {
            return res.json({ success: true, message: 'Đơn hàng đã ở trạng thái hủy trước đó.', order_code: o.order_code, status: 'CANCELLED' });
        }
        if (o.status !== 'PENDING' || o.warehouse_dispatch_confirmed) {
            throw new ApiError(400, 'CANNOT_CANCEL_DISPATCHED', `Đơn hàng đang ở trạng thái "${o.status}" hoặc kho đã xuất hàng, không thể hủy tự động qua API.`);
        }

        const reason = str(req.body && req.body.reason, 300) || `Hủy tự động qua Open API (${req.apiKey.owner_username || req.apiKey.key_name})`;
        await pool.query(
            `UPDATE orders SET status = 'CANCELLED', cancel_reason = $1 WHERE id = $2 AND status = 'PENDING'`,
            [reason, o.id]
        );

        notifyStaff({
            type: 'ORDER_CANCEL',
            title: `⚠️ Hủy đơn Sàn/Web: ${o.order_code}`,
            body: `Lý do: ${reason}`,
            link: `#order-history?order_id=${o.id}`,
            sender_id: req.apiKey.owner_user_id || null,
            sender_name: `Open API (${req.apiKey.owner_username || req.apiKey.key_name})`,
            target_roles: ['ADMIN', 'SUPER_ADMIN', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN']
        });

        return res.json({ success: true, message: 'Đã hủy đơn hàng thành công.', order_code: o.order_code, status: 'CANCELLED' });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Cancel Order]');
    }
});

// =========================================================================
// 5. ĐỒNG BỘ KHÁCH HÀNG & BÁO GIÁ TỪ WEBSITE
// =========================================================================
router.get('/v1/customers/lookup', requireOpenApiKey('customers:read'), async (req, res) => {
    try {
        const phone = normalizeVnPhone(req.query.phone);
        if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Vui lòng truyền tham số ?phone=...');

        const r = await pool.query(
            `SELECT id, customer_code, COALESCE(full_name, name) AS full_name, phone, email, address, COALESCE(tier, 1) AS tier
             FROM customers
             WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[])
             ORDER BY id ASC LIMIT 1`,
            [phoneVariants(phone)]
        );
        return res.json({ success: true, found: Boolean(r.rows[0]), customer: r.rows[0] || null });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Customer Lookup]');
    }
});

router.post('/v1/customers', requireOpenApiKey('customers:write'), async (req, res) => {
    try {
        const b = req.body || {};
        const fullName = str(b.full_name || b.name, 150);
        const phone = normalizeVnPhone(b.phone);
        const email = str(b.email, 150).toLowerCase() || null;
        const address = str(b.address, 500) || null;
        if (fullName.length < 2 || !phone) {
            throw new ApiError(400, 'INVALID_CUSTOMER', 'Vui lòng cung cấp full_name và phone hợp lệ.');
        }

        const existing = await pool.query(
            `SELECT id, customer_code, COALESCE(full_name, name) AS full_name, phone, email, address, COALESCE(tier, 1) AS tier
             FROM customers
             WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[])
             ORDER BY id ASC LIMIT 1`,
            [phoneVariants(phone)]
        );
        if (existing.rows[0]) {
            return res.json({ success: true, created: false, customer: existing.rows[0] });
        }

        const custCode = 'KHW' + Date.now().toString().slice(-6) + crypto.randomInt(100, 999);
        const ins = await pool.query(
            `INSERT INTO customers (customer_code, name, full_name, phone, email, address, tier, vip_level, portal_status)
             VALUES ($1, $2, $3, $4, $5, $6, 1, 1, 'none')
             RETURNING id, customer_code, full_name, phone, email, address, tier`,
            [custCode, fullName, fullName, phone, email, address]
        );
        return res.status(201).json({ success: true, created: true, customer: ins.rows[0] });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Create Customer]');
    }
});

router.post('/v1/quotations', requireOpenApiKey('quotations:write'), async (req, res) => {
    try {
        const b = req.body || {};
        const customerName = str(b.customer_name, 150);
        const phone = normalizeVnPhone(b.phone || b.customer_phone);
        const projectName = str(b.project_name, 200) || `Báo giá Điện Mặt Trời - ${customerName}`;
        const systemType = str(b.system_type || 'HYBRID', 40).toUpperCase();
        const monthlyBill = Math.max(0, Number(b.monthly_bill) || 0);
        const systemKwp = Math.max(0, Number(b.system_kwp) || 0);
        const rawItems = Array.isArray(b.items) ? b.items : [];

        if (!customerName || !phone || rawItems.length === 0) {
            throw new ApiError(400, 'INVALID_QUOTATION', 'Vui lòng cung cấp customer_name, phone và danh sách items.');
        }

        const skus = rawItems.map(i => str(i.sku, 80).toUpperCase()).filter(Boolean);
        const pids = rawItems.map(i => parseInt(i.product_id, 10)).filter(n => n > 0);
        const prodRes = await pool.query(
            `SELECT id, sku, product_name, unit, retail_price,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price
             FROM products
             WHERE UPPER(TRIM(COALESCE(sku, ''))) = ANY($1::text[]) OR id = ANY($2::int[])`,
            [skus, pids]
        );
        const bySku = new Map();
        const byId = new Map();
        prodRes.rows.forEach(p => {
            byId.set(Number(p.id), p);
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
        });

        let totalAmount = 0;
        let totalCost = 0;
        const quoteItems = [];
        for (const it of rawItems) {
            const p = (it.sku && bySku.get(String(it.sku).trim().toUpperCase()))
                || (it.product_id && byId.get(parseInt(it.product_id, 10)));
            if (!p) throw new ApiError(400, 'SKU_NOT_FOUND', `Không tìm thấy thiết bị: "${it.sku || it.product_id}"`);
            const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
            const price = (it.unit_price !== undefined && Number(it.unit_price) > 0)
                ? Math.round(Number(it.unit_price))
                : Math.round(Number(p.retail_price) || 0);
            const cost = Math.max(0, Math.round(Number(p.import_price) || 0));
            totalAmount += price * qty;
            totalCost += cost * qty;
            quoteItems.push({
                product_id: p.id,
                sku: p.sku || '',
                product_name: p.product_name || '',
                unit: p.unit || 'Bộ',
                quantity: qty,
                price,
                total: price * qty
            });
        }

        const quoteCode = 'BG-API-' + Date.now().toString().slice(-6);
        const profitMargin = totalAmount > 0 ? Number((((totalAmount - totalCost) / totalAmount) * 100).toFixed(2)) : 0;
        const saleName = req.apiKey.owner_full_name || req.apiKey.owner_username || 'Open API';
        const createdBy = req.apiKey.owner_username || 'open_api';
        const empId = req.apiKey.owner_user_id ? String(req.apiKey.owner_user_id) : null;

        const ins = await pool.query(
            `INSERT INTO quotations (
                quotation_code, project_name, customer_name, phone, sale_name, created_by, emp_id,
                system_type, monthly_bill, system_kwp, total_amount, total_cost, profit_margin,
                status, items, admin_notes, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12, $13,
                'PENDING', $14::jsonb, $15, NOW(), NOW()
            ) RETURNING id, quotation_code, project_name, customer_name, phone, system_type, system_kwp, total_amount, status, created_at`,
            [
                quoteCode,
                projectName,
                customerName,
                phone,
                saleName,
                createdBy,
                empId,
                systemType,
                monthlyBill,
                systemKwp,
                totalAmount,
                totalCost,
                profitMargin,
                JSON.stringify(quoteItems),
                str(b.notes, 500) || `Tạo từ Open API (${saleName})`
            ]
        );

        return res.status(201).json({
            success: true,
            quotation: {
                ...ins.rows[0],
                items: quoteItems
            }
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Create Quotation]');
    }
});

router.get('/v1/quotations/:idOrCode', requireOpenApiKey('quotations:read'), async (req, res) => {
    try {
        const raw = str(req.params.idOrCode, 80);
        const empId = req.apiKey.owner_user_id ? String(req.apiKey.owner_user_id) : '';
        const createdBy = req.apiKey.owner_username || 'open_api';
        const params = [empId, createdBy, raw];
        let matchSql = `quotation_code = $3`;
        if (/^\d+$/.test(raw)) {
            params.push(parseInt(raw, 10));
            matchSql = `(quotation_code = $3 OR id = $4)`;
        }

        const r = await pool.query(
            `SELECT id, quotation_code, project_name, customer_name, phone, sale_name,
                    system_type, monthly_bill, system_kwp, total_amount, status, items, created_at
             FROM quotations
             WHERE (emp_id = $1 OR created_by = $2) AND ${matchSql}
             LIMIT 1`,
            params
        );
        if (!r.rows[0]) throw new ApiError(404, 'QUOTATION_NOT_FOUND', 'Không tìm thấy báo giá.');
        return res.json({ success: true, quotation: r.rows[0] });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Get Quotation]');
    }
});

// =========================================================================
// 6. BẢO HÀNH ĐIỆN TỬ (TRA CỨU, KÍCH HOẠT & GỬI YÊU CẦU HỖ TRỢ)
// =========================================================================
router.get('/v1/warranties/lookup', requireOpenApiKey('warranties:read'), async (req, res) => {
    try {
        const q = str(req.query.q || req.query.serial || req.query.phone, 100);
        if (!q || q.length < 4) {
            throw new ApiError(400, 'INVALID_QUERY', 'Vui lòng truyền ?q= (mã Serial hoặc Số điện thoại >= 4 ký tự).');
        }
        const variants = phoneVariants(q);
        const r = await pool.query(
            `SELECT w.id, w.serial_number, w.sku,
                    COALESCE(w.custom_product_name, p.product_name, w.sku, 'Thiết bị Điện Mặt Trời') AS product_name,
                    w.customer_name, w.customer_phone, w.activated_at, w.expiry_date, w.warranty_months, w.status, w.order_code,
                    p.image_url
             FROM warranties w
             LEFT JOIN products p ON (w.product_id = p.id OR (w.sku IS NOT NULL AND w.sku <> '' AND w.sku = p.sku))
             WHERE UPPER(TRIM(w.serial_number)) = UPPER($1)
                OR regexp_replace(COALESCE(w.customer_phone, ''), '\\D', '', 'g') = ANY($2::text[])
             ORDER BY w.id DESC
             LIMIT 30`,
            [q, variants.length > 0 ? variants : [q]]
        );

        const now = Date.now();
        const records = r.rows.map(w => {
            const exp = w.expiry_date ? new Date(w.expiry_date) : null;
            const daysRemaining = exp ? Math.max(0, Math.ceil((exp.getTime() - now) / 86400000)) : 0;
            return {
                serial_number: w.serial_number,
                sku: w.sku || '',
                product_name: w.product_name,
                image_url: openApi.resolvePublicUrl(w.image_url),
                customer_name: w.customer_name || '',
                activated_at: w.activated_at,
                expiry_date: w.expiry_date,
                warranty_months: Number(w.warranty_months) || 0,
                status: w.status || 'ACTIVE',
                is_valid: w.status !== 'NO_WARRANTY' && daysRemaining > 0,
                days_remaining: daysRemaining,
                order_code: w.order_code || null
            };
        });

        return res.json({ success: true, count: records.length, warranties: records });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Warranty Lookup]');
    }
});

router.post('/v1/warranties/activate', requireOpenApiKey('warranties:write'), async (req, res) => {
    try {
        const b = req.body || {};
        const serial = str(b.serial_number, 100).toUpperCase();
        const customerName = str(b.customer_name, 150);
        const customerPhone = normalizeVnPhone(b.customer_phone);
        const customerAddress = str(b.customer_address, 400);
        const sku = str(b.sku, 80);

        if (!serial || !customerName || !customerPhone) {
            throw new ApiError(400, 'INVALID_PARAMS', 'Vui lòng cung cấp serial_number, customer_name và customer_phone.');
        }

        const existed = await pool.query(
            `SELECT serial_number, status, activated_at, customer_name FROM warranties WHERE UPPER(TRIM(serial_number)) = $1 LIMIT 1`,
            [serial]
        );
        if (existed.rows[0]) {
            throw new ApiError(409, 'ALREADY_ACTIVATED', `Mã Serial ${serial} đã được kích hoạt trước đó.`);
        }

        let productId = b.product_id ? parseInt(b.product_id, 10) : null;
        let finalSku = sku;
        let months = 60;
        if (productId || finalSku) {
            const pRes = await pool.query(
                `SELECT id, sku, product_name, category FROM products WHERE id = $1 OR UPPER(COALESCE(sku, '')) = UPPER($2) LIMIT 1`,
                [productId || 0, finalSku || '']
            );
            if (pRes.rows[0]) {
                productId = pRes.rows[0].id;
                finalSku = pRes.rows[0].sku || finalSku;
                const lower = `${pRes.rows[0].category || ''} ${pRes.rows[0].product_name || ''}`.toLowerCase();
                if (lower.includes('tấm pin') || lower.includes('panel')) months = 120;
                else if (lower.includes('bơm') || lower.includes('pump')) months = 36;
            }
        }

        const now = new Date();
        const expiry = new Date(now);
        expiry.setMonth(expiry.getMonth() + months);

        const ins = await pool.query(
            `INSERT INTO warranties (
                serial_number, sku, product_id, customer_name, customer_phone, customer_address,
                purchase_date, installation_date, notes, warranty_months, activated_at, expiry_date, status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), $11, 'ACTIVE')
            RETURNING serial_number, sku, customer_name, activated_at, expiry_date, warranty_months, status`,
            [
                serial,
                finalSku || '',
                productId,
                customerName,
                customerPhone,
                customerAddress,
                now,
                now,
                `Kích hoạt qua Open API (${req.apiKey.owner_username || req.apiKey.key_name})`,
                String(months),
                expiry
            ]
        );

        return res.status(201).json({ success: true, message: 'Kích hoạt bảo hành điện tử thành công!', warranty: ins.rows[0] });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Warranty Activate]');
    }
});

router.post('/v1/warranties/claims', requireOpenApiKey('warranties:write'), async (req, res) => {
    try {
        const b = req.body || {};
        const serial = str(b.serial_number, 100).toUpperCase();
        const customerName = str(b.customer_name, 150);
        const customerPhone = normalizeVnPhone(b.customer_phone);
        const detail = str(b.detail, 1500);
        if (!serial || !customerName || !customerPhone || !detail) {
            throw new ApiError(400, 'INVALID_CLAIM', 'Vui lòng điền đủ serial_number, customer_name, customer_phone và detail.');
        }

        const requestCode = `BH-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`;
        const images = Array.isArray(b.images) ? b.images.slice(0, 10) : [];

        const ins = await pool.query(
            `INSERT INTO warranty_issues (
                serial_number, request_code, customer_name, customer_phone, customer_address,
                detail, issue_type, priority, service_type, images, status, technician_notes, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, 'BINH_THUONG', 'GUI_TRUNG_TAM', $8::jsonb, 'Đang tiếp nhận', $9, NOW(), NOW()
            ) RETURNING id, request_code, serial_number, status, created_at`,
            [
                serial,
                requestCode,
                customerName,
                customerPhone,
                str(b.customer_address, 400),
                detail,
                str(b.issue_type || 'Sự cố thiết bị', 100),
                JSON.stringify(images),
                `Tiếp nhận qua Open API (${req.apiKey.owner_username || req.apiKey.key_name})`
            ]
        );

        return res.status(201).json({
            success: true,
            message: 'Đã ghi nhận phiếu yêu cầu bảo hành kỹ thuật.',
            claim: ins.rows[0]
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Warranty Claim]');
    }
});

router.get('/v1/warranties/claims/:code', requireOpenApiKey('warranties:read'), async (req, res) => {
    try {
        const code = str(req.params.code, 60);
        const r = await pool.query(
            `SELECT request_code, serial_number, customer_name, status, detail, technician_notes, created_at, updated_at
             FROM warranty_issues
             WHERE UPPER(TRIM(request_code)) = UPPER($1)
             LIMIT 1`,
            [code]
        );
        if (!r.rows[0]) throw new ApiError(404, 'CLAIM_NOT_FOUND', 'Không tìm thấy mã phiếu bảo hành.');
        return res.json({ success: true, claim: r.rows[0] });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Get Claim]');
    }
});

// =========================================================================
// 7. CẤU HÌNH & KIỂM THỬ WEBHOOK ĐỒNG BỘ TỰ ĐỘNG
// =========================================================================
router.get('/v1/webhooks', requireOpenApiKey('webhooks:manage'), (req, res) => {
    const k = req.apiKey;
    return res.json({
        success: true,
        webhook: {
            webhook_url: k.webhook_url || null,
            webhook_events: k.webhook_events || [],
            has_signing_secret: Boolean(k.webhook_secret)
        }
    });
});

router.put('/v1/webhooks', requireOpenApiKey('webhooks:manage'), async (req, res) => {
    try {
        const b = req.body || {};
        const url = str(b.webhook_url, 500) || null;
        if (url && !/^https?:\/\//i.test(url)) {
            throw new ApiError(400, 'INVALID_WEBHOOK_URL', 'webhook_url phải bắt đầu bằng https:// hoặc http://');
        }
        const events = Array.isArray(b.webhook_events)
            ? b.webhook_events.map(e => str(e, 60)).filter(Boolean)
            : ['order.status_changed', 'inventory.updated'];

        const secret = req.apiKey.webhook_secret || openApi.generateWebhookSecret();
        await pool.query(
            `UPDATE api_partner_keys
             SET webhook_url = $1,
                 webhook_events = $2::jsonb,
                 webhook_secret = $3,
                 updated_at = NOW()
             WHERE id = $4`,
            [url, JSON.stringify(events), secret, req.apiKey.id]
        );
        openApi.invalidateKeyCache();

        return res.json({
            success: true,
            message: 'Đã lưu cấu hình Webhook thành công.',
            webhook: {
                webhook_url: url,
                webhook_events: events,
                webhook_secret: secret
            }
        });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Update Webhook]');
    }
});

router.post('/v1/webhooks/test', requireOpenApiKey('webhooks:manage'), async (req, res) => {
    try {
        if (!req.apiKey.webhook_url) {
            throw new ApiError(400, 'NO_WEBHOOK_URL', 'Chưa cấu hình webhook_url. Vui lòng gọi PUT /api/open/v1/webhooks trước.');
        }
        const result = await openApi.dispatchPartnerWebhook(req.apiKey, 'webhook.ping', {
            message: 'Sự kiện kiểm tra kết nối Webhook từ SUNGO ERP Open API v1',
            owner: req.apiKey.owner_username
        });
        return res.json({ success: true, delivery: result });
    } catch (err) {
        return sendApiError(res, err, '[OpenAPI Test Webhook]');
    }
});

module.exports = router;
