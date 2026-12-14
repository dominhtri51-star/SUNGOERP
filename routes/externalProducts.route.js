/**
 * SUNGO ERP – Read-Only External Products Sync API for `shopee-hkd-ketoan`
 *
 * Endpoints:
 *   - GET /api/v1/external/products
 *   - GET /api/v1/external/products/:sku
 *
 * Security & Isolation:
 *   - Strictly READ-ONLY (GET / HEAD / OPTIONS only).
 *   - Constant-time API Key verification against `process.env.EXTERNAL_PRODUCTS_API_KEY`
 *     via `X-API-Key: <key>` or `Authorization: Bearer <key>`.
 *   - Zero exposure of `import_price`, `cost_price`, internal customers, orders, or staff accounts.
 *   - `Cache-Control: no-store` enforced on all responses.
 */
const express = require('express');
const crypto = require('crypto');
const pool = require('../config/database');

const router = express.Router();

const PUBLIC_FILE_ORIGIN = (process.env.EXTERNAL_PUBLIC_ORIGIN || 'https://app.sungo.vn').replace(/\/+$/, '');

// Tự động bổ sung cột `updated_at` + trigger cập nhật tự động trên bảng `products`
// (hoàn toàn không xâm phạm hay làm thay đổi bất kỳ câu lệnh SQL nào của #admin-products)
let updatedAtSchemaPromise = null;
function ensureProductsUpdatedAtTrigger() {
    if (!updatedAtSchemaPromise) {
        updatedAtSchemaPromise = (async () => {
            await pool.query(`
                ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
                UPDATE products
                SET updated_at = COALESCE(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', NOW())
                WHERE updated_at IS NULL;
                ALTER TABLE products ALTER COLUMN updated_at SET DEFAULT NOW();

                CREATE OR REPLACE FUNCTION fn_touch_products_updated_at()
                RETURNS TRIGGER AS $$
                BEGIN
                    NEW.updated_at = NOW();
                    RETURN NEW;
                END;
                $$ LANGUAGE plpgsql;

                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_trigger WHERE tgname = 'trg_products_touch_updated_at'
                    ) THEN
                        CREATE TRIGGER trg_products_touch_updated_at
                        BEFORE UPDATE ON products
                        FOR EACH ROW
                        EXECUTE FUNCTION fn_touch_products_updated_at();
                    END IF;
                END $$;
            `);
        })().catch(err => {
            console.warn('[ExternalProductsAPI] updated_at trigger init warning:', err.message);
            updatedAtSchemaPromise = null;
        });
    }
    return updatedAtSchemaPromise;
}
ensureProductsUpdatedAtTrigger();

// Cache danh mục mã kho (W_xxx -> KBH, KBD, KGL) trong 60s để map `stockByWarehouse` chính xác như #admin-products
let warehouseMapCache = { at: 0, map: new Map() };
async function getWarehouseCodeMap() {
    const now = Date.now();
    if (warehouseMapCache.at > 0 && now - warehouseMapCache.at < 60 * 1000) {
        return warehouseMapCache.map;
    }
    const map = new Map();
    try {
        const res = await pool.query(
            `SELECT setting_value FROM system_settings WHERE setting_key = 'warehouses' LIMIT 1`
        );
        const raw = res.rows[0] && res.rows[0].setting_value;
        const arr = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
        if (Array.isArray(arr)) {
            for (const w of arr) {
                if (w && w.id) {
                    const key = String(w.code || w.name || w.id).trim();
                    map.set(String(w.id).trim(), key);
                }
            }
        }
    } catch (_) {}
    warehouseMapCache = { at: now, map };
    return map;
}

// Định dạng thời gian chuẩn ISO-8601 múi giờ Việt Nam (+07:00)
function toVnIsoString(input) {
    const d = input ? new Date(input) : new Date();
    if (Number.isNaN(d.getTime())) return null;
    const vnMs = d.getTime() + 7 * 3600 * 1000;
    const vn = new Date(vnMs);
    const pad = (n) => String(n).padStart(2, '0');
    return (
        `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}` +
        `T${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}+07:00`
    );
}

function toNum(val, fallback = 0) {
    if (val === null || val === undefined || val === '') return fallback;
    const n = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(n) ? n : fallback;
}

function parseJsonSafe(raw, fallback) {
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw === 'object') return raw;
    if (typeof raw === 'string') {
        const t = raw.trim();
        if (!t) return fallback;
        try {
            return JSON.parse(t);
        } catch (_) {
            return fallback;
        }
    }
    return fallback;
}

function resolveAbsoluteAssetUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const t = rawUrl.trim();
    if (!t || t === 'null' || t === 'undefined' || t === '/assets/no-image.png' || t === '/assets/no-image.svg') {
        return null;
    }
    if (t.startsWith('http://') || t.startsWith('https://')) return t;
    if (t.startsWith('/')) return `${PUBLIC_FILE_ORIGIN}${t}`;
    return `${PUBLIC_FILE_ORIGIN}/${t}`;
}

function computeStockNcc(row) {
    const supArr = parseJsonSafe(row.supplier_stocks, []);
    if (Array.isArray(supArr) && supArr.length > 0) {
        const sum = supArr.reduce((acc, item) => acc + Math.max(0, toNum(item && item.qty, 0)), 0);
        return Number(sum.toFixed(4));
    }
    return Number(toNum(row.virtual_stock, 0).toFixed(4));
}

function mapProductToExternalDto(row, whCodeMap, isActive = true, overrideUpdatedAt = null) {
    // 1. Tồn kho thực tế (giữ nguyên số âm nếu kho xuất âm trước khi nhập PO như trên #admin-products)
    const stockReal = Number(toNum(row.stock_qty, 0).toFixed(4));
    const stockNcc = computeStockNcc(row);
    const stockTotal = Number((stockReal + stockNcc).toFixed(4));

    // 2. Tồn kho chi tiết theo từng kho chi nhánh (KBH, KBD, KGL...)
    const rawStocks = parseJsonSafe(row.stocks, null);
    let stockByWarehouse = null;
    if (rawStocks && typeof rawStocks === 'object' && !Array.isArray(rawStocks)) {
        const entries = Object.entries(rawStocks);
        if (entries.length > 0) {
            stockByWarehouse = {};
            for (const [whId, qtyVal] of entries) {
                const code = whCodeMap.get(whId) || whId;
                stockByWarehouse[code] = Number(toNum(qtyVal, 0).toFixed(4));
            }
        }
    }

    // 3. Hình ảnh đại diện & bộ sưu tập ảnh phụ
    const imageUrl = resolveAbsoluteAssetUrl(row.image_url);
    const gallerySet = new Set();
    for (const col of [row.gallery, row.desc_images]) {
        const arr = parseJsonSafe(col, []);
        if (Array.isArray(arr)) {
            for (const entry of arr) {
                const u = resolveAbsoluteAssetUrl(typeof entry === 'string' ? entry : (entry && entry.url));
                if (u && u !== imageUrl) gallerySet.add(u);
            }
        }
    }

    // 4. Thuế suất VAT (trong DB lưu 8, 10, 0 hoặc -1 cho KCT)
    const hasVat = row.vat_rate !== null && row.vat_rate !== undefined && String(row.vat_rate).trim() !== '';
    const vatRate = hasVat ? toNum(row.vat_rate, null) : null;

    const brandTrimmed = row.brand !== null && row.brand !== undefined ? String(row.brand).trim() : '';

    return {
        sku: String(row.sku || '').trim(),
        name: String(row.product_name || '').trim(),
        brand: brandTrimmed ? brandTrimmed : null,
        category: String(row.category || 'Khác').trim(),
        unit: String(row.unit || 'Bộ').trim(),
        isActive: Boolean(isActive),
        vatRate,
        priceIncludesVat: null,
        priceNpp: toNum(row.price_6, 0),
        priceSuperVip: toNum(row.price_5, 0),
        priceVipWholesale: toNum(row.price_4, 0),
        priceInstaller: toNum(row.price_3, 0),
        pricePromo: toNum(row.price_2, 0),
        priceListed: toNum(row.retail_price, 0),
        stockReal,
        stockNcc,
        stockTotal,
        stockByWarehouse,
        weightGrams: null,
        lengthCm: null,
        widthCm: null,
        heightCm: null,
        warrantyMonths: null,
        imageUrl,
        galleryUrls: Array.from(gallerySet),
        updatedAt: toVnIsoString(overrideUpdatedAt || row.updated_at || row.created_at)
    };
}

// Bắt buộc Cache-Control: no-store & chặn mọi method ngoài GET / HEAD / OPTIONS
router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }
    return next();
});

// Middleware xác thực hằng thời gian (Constant-time comparison) với EXTERNAL_PRODUCTS_API_KEY
function extractProvidedKey(req) {
    const xApiKey = req.headers['x-api-key'];
    if (typeof xApiKey === 'string' && xApiKey.trim()) {
        return xApiKey.trim();
    }
    const auth = req.headers['authorization'] || req.headers['Authorization'];
    if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
        return auth.replace(/^Bearer\s+/i, '').trim();
    }
    return '';
}

function constantTimeKeyMatch(expectedKey, providedKey) {
    if (!expectedKey || !providedKey) return false;
    // Băm SHA-256 cả 2 chuỗi về cố định 32 bytes trước khi timingSafeEqual để không lộ độ dài key
    const hashExpected = crypto.createHash('sha256').update(String(expectedKey), 'utf8').digest();
    const hashProvided = crypto.createHash('sha256').update(String(providedKey), 'utf8').digest();
    const hashesEqual = crypto.timingSafeEqual(hashExpected, hashProvided);
    return hashesEqual && expectedKey.length === providedKey.length;
}

router.use((req, res, next) => {
    const configuredKey = String(process.env.EXTERNAL_PRODUCTS_API_KEY || '').trim();
    const providedKey = extractProvidedKey(req);
    if (!configuredKey || !constantTimeKeyMatch(configuredKey, providedKey)) {
        return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    return next();
});

// Chỉ SELECT đúng các cột cho phép (TUYỆT ĐỐI KHÔNG SELECT import_price, bin_location, accounting_code, warehouse_prices)
const EXTERNAL_SAFE_COLS = `
    id, sku, product_name, brand, category, unit, vat_rate,
    retail_price, price_2, price_3, price_4, price_5, price_6,
    stock_qty, virtual_stock, stocks, supplier_stocks,
    image_url, gallery, desc_images, created_at, updated_at
`;

/**
 * 1. GET /api/v1/external/products
 * Query params:
 *   - in_stock=1
 *   - updated_since=<ISO_DATE>
 *   - sku=<SKU>
 *   - include_inactive=1
 */
router.get('/products', async (req, res) => {
    try {
        await ensureProductsUpdatedAtTrigger();
        const whCodeMap = await getWarehouseCodeMap();

        const onlyInStock = String(req.query.in_stock || '') === '1' || String(req.query.in_stock || '').toLowerCase() === 'true';
        const includeInactive = String(req.query.include_inactive || '') === '1' || String(req.query.include_inactive || '').toLowerCase() === 'true';
        const skuFilter = req.query.sku ? String(req.query.sku).trim() : '';

        let updatedSinceDate = null;
        if (req.query.updated_since) {
            const parsed = new Date(String(req.query.updated_since));
            if (Number.isNaN(parsed.getTime())) {
                return res.status(400).json({ ok: false, error: 'Invalid updated_since ISO date' });
            }
            updatedSinceDate = parsed;
        }

        const conds = [`COALESCE(TRIM(sku), '') <> ''`];
        const params = [];

        if (skuFilter) {
            params.push(skuFilter);
            conds.push(`UPPER(TRIM(sku)) = UPPER(TRIM($${params.length}))`);
        }

        if (updatedSinceDate) {
            params.push(updatedSinceDate.toISOString());
            conds.push(`COALESCE(updated_at, created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') >= $${params.length}::timestamptz`);
        }

        const activeRes = await pool.query(
            `SELECT ${EXTERNAL_SAFE_COLS}
             FROM products
             WHERE ${conds.join(' AND ')}
             ORDER BY id ASC`,
            params
        );

        const activeSkuSet = new Set();
        let items = activeRes.rows.map(row => {
            const dto = mapProductToExternalDto(row, whCodeMap, true);
            activeSkuSet.add(dto.sku.toUpperCase());
            return dto;
        });

        // Nếu truyền include_inactive=1: nạp thêm các mã đã ngừng bán / nằm trong Thùng rác (system_trash_bin)
        if (includeInactive) {
            try {
                const trashRes = await pool.query(
                    `SELECT item_code, item_title, deleted_at, payload
                     FROM system_trash_bin
                     WHERE entity_type = 'PRODUCT' AND status = 'TRASHED'
                     ORDER BY deleted_at DESC`
                );
                for (const tr of trashRes.rows) {
                    const rawPayload = parseJsonSafe(tr.payload, {});
                    const pObj = (rawPayload && rawPayload.product && typeof rawPayload.product === 'object')
                        ? rawPayload.product
                        : rawPayload;
                    const trSku = String((pObj && pObj.sku) || tr.item_code || '').trim();
                    if (!trSku) continue;
                    const upperSku = trSku.toUpperCase();
                    if (activeSkuSet.has(upperSku)) continue;
                    if (skuFilter && upperSku !== skuFilter.toUpperCase()) continue;
                    if (updatedSinceDate && tr.deleted_at && new Date(tr.deleted_at) < updatedSinceDate) continue;

                    activeSkuSet.add(upperSku);
                    items.push(
                        mapProductToExternalDto(
                            {
                                ...pObj,
                                sku: trSku,
                                product_name: (pObj && pObj.product_name) || tr.item_title || trSku
                            },
                            whCodeMap,
                            false,
                            tr.deleted_at
                        )
                    );
                }
            } catch (_) {}
        }

        if (onlyInStock) {
            items = items.filter(it => it.stockTotal > 0);
        }

        return res.status(200).json({
            ok: true,
            extractedAt: toVnIsoString(new Date()),
            count: items.length,
            items
        });
    } catch (err) {
        console.error('[ExternalProductsAPI List Error]', err);
        return res.status(500).json({ ok: false, error: 'Internal Server Error' });
    }
});

/**
 * 2. GET /api/v1/external/products/:sku
 * Tra nhanh 1 mã SKU cụ thể (không phân biệt hoa thường), trả 404 nếu không tồn tại.
 */
router.get('/products/:sku', async (req, res) => {
    try {
        await ensureProductsUpdatedAtTrigger();
        const rawSku = String(req.params.sku || '').trim();
        if (!rawSku) {
            return res.status(404).json({ ok: false, error: 'Product not found' });
        }

        const whCodeMap = await getWarehouseCodeMap();
        const r = await pool.query(
            `SELECT ${EXTERNAL_SAFE_COLS}
             FROM products
             WHERE UPPER(TRIM(sku)) = UPPER(TRIM($1))
             LIMIT 1`,
            [rawSku]
        );

        if (r.rows.length > 0) {
            const item = mapProductToExternalDto(r.rows[0], whCodeMap, true);
            return res.status(200).json({
                ok: true,
                extractedAt: toVnIsoString(new Date()),
                item
            });
        }

        // Kiểm tra nếu truyền include_inactive=1 thì tìm thêm trong system_trash_bin
        const includeInactive = String(req.query.include_inactive || '') === '1' || String(req.query.include_inactive || '').toLowerCase() === 'true';
        if (includeInactive) {
            try {
                const trRes = await pool.query(
                    `SELECT item_code, item_title, deleted_at, payload
                     FROM system_trash_bin
                     WHERE entity_type = 'PRODUCT' AND status = 'TRASHED'
                       AND UPPER(TRIM(item_code)) = UPPER(TRIM($1))
                     ORDER BY deleted_at DESC LIMIT 1`,
                    [rawSku]
                );
                if (trRes.rows[0]) {
                    const tr = trRes.rows[0];
                    const rawPayload = parseJsonSafe(tr.payload, {});
                    const pObj = (rawPayload && rawPayload.product && typeof rawPayload.product === 'object')
                        ? rawPayload.product
                        : rawPayload;
                    const item = mapProductToExternalDto(
                        {
                            ...pObj,
                            sku: String((pObj && pObj.sku) || tr.item_code || rawSku).trim(),
                            product_name: (pObj && pObj.product_name) || tr.item_title || rawSku
                        },
                        whCodeMap,
                        false,
                        tr.deleted_at
                    );
                    return res.status(200).json({
                        ok: true,
                        extractedAt: toVnIsoString(new Date()),
                        item
                    });
                }
            } catch (_) {}
        }

        return res.status(404).json({ ok: false, error: 'Product not found' });
    } catch (err) {
        console.error('[ExternalProductsAPI Detail Error]', err);
        return res.status(500).json({ ok: false, error: 'Internal Server Error' });
    }
});

module.exports = router;
