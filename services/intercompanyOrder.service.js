/**
 * SUNGO ERP – Dịch vụ Đồng Bộ Đơn Hàng Nội Bộ (Intercompany Auto-PO & HQ Order)
 *
 * Luồng đồng bộ đầy đủ vòng đời giữa Công ty con / Chi nhánh (GIALAI, BMT, 5S, ...) và Hội sở (HQ):
 *  1. Khi đơn chi nhánh sang Lệnh Xuất (`SHIPPING_CMD`) hoặc BOQ chốt (`allowAnyStatus`):
 *     - Tự tạo PO mua hàng từ Hội sở (`PO-HQ-<order_code>`) trong bảng `purchases` của chi nhánh.
 *     - Tự tạo Đơn Bán Hàng nội bộ (`IC-<subCode>-<order_code>`) trạng thái `PROCESSING` tại DB Hội sở (`pool.hq`).
 *  2. Khi chi nhánh CHỈNH SỬA ĐƠN HÀNG (thêm/bớt sản phẩm, đổi số lượng, đổi thông tin giao hàng):
 *     - Tự động cập nhật lại PO mua hàng của chi nhánh (items, tổng tiền, ghi chú thay đổi).
 *     - Nếu Đơn Hội sở CHƯA HOÀN TẤT (`PENDING`/`PROCESSING`/`SHIPPING_CMD`/`PACKED`/`SHIPPED`):
 *       → Tự động đồng bộ TRỰC TIẾP 1-1 trên chính đơn `IC-<subCode>-<order_code>` (cập nhật toàn bộ `order_items`, tổng tiền, giá vốn, tồn kho delta & công nợ) để hóa đơn/chứng từ luôn khớp 100% giữa Chi nhánh & Hội sở.
 *       → Nếu kho Hội sở đã soạn xong (`PACKED`) hoặc đã giao (`SHIPPED`) mà chi nhánh có thêm hàng / tăng số lượng: tự động đẩy lại về `SHIPPING_CMD` (Lệnh Xuất) kèm cảnh báo để kho soạn bổ sung, tránh giao thiếu hàng!
 *     - Chỉ khi Đơn Hội sở ĐÃ HOÀN TẤT KHÓA SỔ (`COMPLETED`):
 *       → Giữ nguyên chứng từ đã khóa sổ & tự động tạo Đơn Bổ Sung `IC-<subCode>-<order_code>-BS<n>` cho phần hàng thêm mới.
 *  3. Khi chi nhánh HỦY ĐƠN (`CANCELLED`/`RETURNED`):
 *     - Hủy PO chưa nhập kho & Hủy Đơn Hội sở chưa xuất giao (`SHIPPED`/`COMPLETED` sẽ báo khẩn Hội sở xử lý thu hồi, không tự hoàn tồn kho).
 *  4. Đồng bộ NGƯỢC 2 CHIỀU (Hội sở -> Chi nhánh):
 *     - Khi kho/sale Hội sở cập nhật trạng thái giao vận (`PACKED`/`SHIPPED`/`COMPLETED`), chành xe, tài xế, biển số, ảnh giao nhận hoặc Serial trên đơn `IC-...` → tự cập nhật sang đơn hàng & PO bên chi nhánh.
 */

const pool = require('../config/database');
const notificationService = require('./notification.service');
const fifoInventory = require('./fifoInventory.service');
const customerDebt = require('./customerDebt.service');

const HQ_SUPPLIER_CODE = 'NCC-HQ-SUNGO';
const HQ_SUPPLIER_NAME = 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO (Hội sở)';
const HQ_SUPPLIER_TAX = '0315614349';

const HQ_OPEN_STATUSES = new Set(['PENDING', 'NEW', 'PROCESSING', 'CONFIRMED', 'SHIPPING_CMD', 'PACKED', 'SHIPPED']);
const HQ_LOCKED_CANCEL_STATUSES = new Set(['SHIPPED', 'COMPLETED']);
const HQ_SHIPPED_STATUSES = new Set(['COMPLETED']);
const PO_RECEIVED_STATUSES = new Set(['HOÀN TẤT NHẬP KHO', 'ĐÃ NHẬP KHO', 'COMPLETED']);

const DELIVERY_MODE_DIRECT = 'DIRECT_CUSTOMER';
const DELIVERY_MODE_BRANCH_WH = 'BRANCH_WAREHOUSE';

function normalizeDeliveryMode(raw) {
    const up = String(raw || '').trim().toUpperCase();
    if (up === DELIVERY_MODE_BRANCH_WH || up === 'BRANCH' || up === 'WAREHOUSE') return DELIVERY_MODE_BRANCH_WH;
    return DELIVERY_MODE_DIRECT;
}

const _ensuredDeliveryModeDbs = new Set();
async function ensureDeliveryModeColumn(dbPool) {
    if (!dbPool || typeof dbPool.query !== 'function') return;
    let dbKey = 'default';
    try {
        if (dbPool === pool && typeof pool.getCompanyContext === 'function') {
            const ctx = pool.getCompanyContext();
            dbKey = (ctx && (ctx.db_name || ctx.code)) ? String(ctx.db_name || ctx.code) : 'HQ';
        } else if (dbPool === pool.hq) {
            dbKey = 'HQ';
        } else if (dbPool.options && dbPool.options.database) {
            dbKey = String(dbPool.options.database);
        }
    } catch (_) {}
    if (_ensuredDeliveryModeDbs.has(dbKey)) return;
    try {
        // Kiểm tra nhẹ trong information_schema trước — tránh khóa ACCESS EXCLUSIVE nếu cột đã có!
        const chk = await dbPool.query(
            `SELECT 1 FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'intercompany_delivery_mode' LIMIT 1`
        );
        if (!chk.rows.length) {
            await dbPool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS intercompany_delivery_mode VARCHAR(30) DEFAULT 'DIRECT_CUSTOMER'`);
        }
        _ensuredDeliveryModeDbs.add(dbKey);
    } catch (e) {
        console.warn('[IntercompanyOrder] ensureDeliveryModeColumn warning:', e.message);
    }
}

const _brandingCache = new Map();
const BRANDING_CACHE_TTL_MS = 60 * 1000;

async function getSubsidiaryBranding(subCode) {
    const code = String(subCode || '').toUpperCase().trim();
    if (!code || code === 'HQ') return null;
    const cached = _brandingCache.get(code);
    if (cached && (Date.now() - cached.ts) < BRANDING_CACHE_TTL_MS) {
        return cached.data;
    }
    try {
        const companyContext = require('./companyContext.service');
        const subCompany = await companyContext.getCompanyByCode(code);
        if (!subCompany || subCompany.is_hq) return null;

        let settingsMap = {};
        if (subCompany.db_name) {
            const subPool = pool.getPoolForDb(subCompany.db_name);
            if (subPool) {
                try {
                    const sRes = await subPool.query(
                        `SELECT setting_key, setting_value FROM system_settings
                         WHERE setting_key IN (
                            'store_name','store_phone','store_address','store_logo','store_tax',
                            'company_name','company_hotline','company_address','company_stamp_url',
                            'shipping_sender_name','shipping_sender_phone','shipping_sender_address',
                            'shipping_title','shipping_warning_text','shipping_footer_text',
                            'delivery_store_name','delivery_store_phone','delivery_store_address',
                            'delivery_title','delivery_notes','delivery_sign_deliverer','delivery_sign_receiver'
                         )`
                    );
                    for (const r of (sRes.rows || [])) {
                        settingsMap[r.setting_key] = r.setting_value;
                    }
                } catch (_) {}
            }
        }

        const pick = (...vals) => {
            for (const v of vals) {
                if (v !== null && v !== undefined && String(v).trim() !== '') return String(v).trim();
            }
            return '';
        };

        const data = {
            sub_company_code: code,
            sub_company_name: pick(subCompany.name, settingsMap.company_name, settingsMap.store_name, code),
            sub_short_name: pick(subCompany.short_name, subCompany.name, code),
            sub_phone: pick(subCompany.phone, settingsMap.company_hotline, settingsMap.store_phone),
            sub_address: pick(subCompany.address, settingsMap.company_address, settingsMap.store_address),
            sub_tax: pick(subCompany.tax_code, settingsMap.store_tax),
            sender_name: pick(settingsMap.shipping_sender_name, settingsMap.store_name, subCompany.name, subCompany.short_name, code),
            sender_phone: pick(settingsMap.shipping_sender_phone, settingsMap.store_phone, subCompany.phone),
            sender_address: pick(settingsMap.shipping_sender_address, settingsMap.store_address, subCompany.address),
            sender_logo: pick(settingsMap.store_logo, subCompany.logo_url),
            company_stamp_url: pick(settingsMap.company_stamp_url),
            delivery_store_name: pick(settingsMap.delivery_store_name, settingsMap.store_name, subCompany.name, subCompany.short_name, code),
            delivery_store_phone: pick(settingsMap.delivery_store_phone, settingsMap.store_phone, subCompany.phone),
            delivery_store_address: pick(settingsMap.delivery_store_address, settingsMap.store_address, subCompany.address),
            delivery_title: pick(settingsMap.delivery_title, 'PHIẾU XUẤT KHO KIÊM BIÊN BẢN GIAO HÀNG'),
            delivery_notes: pick(settingsMap.delivery_notes),
            delivery_sign_deliverer: pick(settingsMap.delivery_sign_deliverer, 'THỦ KHO XUẤT / NGƯỜI GIAO HÀNG'),
            delivery_sign_receiver: pick(settingsMap.delivery_sign_receiver, 'BÊN NHẬN / NGƯỜI NHẬN HÀNG'),
            shipping_title: pick(settingsMap.shipping_title, 'PHIẾU GỬI HÀNG CHÀNH XE'),
            shipping_warning_text: pick(settingsMap.shipping_warning_text, '⚠️ HÀNG ĐIỆN TỬ - DỄ VỠ XIN NHẸ TAY • KHÔNG ĐÈ NẶNG'),
            shipping_footer_text: pick(settingsMap.shipping_footer_text, 'Ký nhận chành xe: ........................')
        };
        _brandingCache.set(code, { ts: Date.now(), data });
        return data;
    } catch (e) {
        console.warn('[IntercompanyOrder] getSubsidiaryBranding error:', e.message);
        return null;
    }
}

async function resolveIntercompanyBrandingForOrder(ord) {
    if (!ord || !ord.order_code) return null;
    const hqCode = String(ord.order_code).trim();
    const m = hqCode.match(/^IC-([A-Z0-9_]+)-(.+?)(?:-BS\d+)?$/i);
    if (!m) return null;
    const subCode = String(m[1]).toUpperCase().trim();
    const subOrderCode = String(m[2]).trim();
    const branding = await getSubsidiaryBranding(subCode);
    if (!branding) return null;
    const deliveryMode = normalizeDeliveryMode(ord.intercompany_delivery_mode);
    return {
        is_intercompany: true,
        is_supplementary: /-BS\d+$/i.test(hqCode),
        sub_order_code: subOrderCode,
        delivery_mode: deliveryMode,
        ...branding
    };
}

async function resolveSubsidiaryShipTo(subPool, order, subCompany) {
    const deliveryMode = normalizeDeliveryMode(order.intercompany_delivery_mode);
    const subCode = String(subCompany.code || '').toUpperCase().trim();
    const subName = String(subCompany.name || subCompany.short_name || subCode).trim();
    const subShort = String(subCompany.short_name || subName).trim();

    let subCust = null;
    if (order.customer_id) {
        try {
            const cRes = await subPool.query(
                `SELECT id, full_name, name, phone, address FROM customers WHERE id = $1 LIMIT 1`,
                [order.customer_id]
            );
            subCust = cRes.rows[0] || null;
        } catch (_) {}
    }

    const endCustName = String(order.recipient_name || order.customer_name || (subCust && (subCust.full_name || subCust.name)) || 'Khách Lẻ').trim();
    const endCustPhone = String(order.recipient_phone || order.customer_phone || (subCust && subCust.phone) || '').trim();
    const endCustAddress = String(order.license_plate || order.customer_address || (subCust && subCust.address) || '').trim();

    if (deliveryMode === DELIVERY_MODE_BRANCH_WH) {
        return {
            delivery_mode: DELIVERY_MODE_BRANCH_WH,
            recipient_name: `Kho ${subShort} (${subCode})`,
            recipient_phone: String(subCompany.phone || '').trim(),
            license_plate: String(subCompany.address || '').trim(),
            delivery_company: String(order.delivery_company || '').trim(),
            carrier_address: String(order.carrier_address || '').trim(),
            driver_name: String(order.driver_name || '').trim(),
            vehicle_plate: String(order.vehicle_plate || '').trim(),
            shipping_note: String(order.shipping_note || '').trim(),
            fee_payer: String(order.fee_payer || '').trim(),
            end_customer_name: endCustName,
            end_customer_phone: endCustPhone,
            end_customer_address: endCustAddress
        };
    }

    return {
        delivery_mode: DELIVERY_MODE_DIRECT,
        recipient_name: endCustName,
        recipient_phone: endCustPhone,
        license_plate: endCustAddress,
        delivery_company: String(order.delivery_company || '').trim(),
        carrier_address: String(order.carrier_address || '').trim(),
        driver_name: String(order.driver_name || '').trim(),
        vehicle_plate: String(order.vehicle_plate || '').trim(),
        shipping_note: String(order.shipping_note || '').trim(),
        fee_payer: String(order.fee_payer || '').trim(),
        end_customer_name: endCustName,
        end_customer_phone: endCustPhone,
        end_customer_address: endCustAddress
    };
}

function isShipToDifferent(hqOrd, shipTo) {
    if (!hqOrd || !shipTo) return false;
    const eq = (a, b) => String(a || '').trim() === String(b || '').trim();
    return !(
        eq(hqOrd.intercompany_delivery_mode || DELIVERY_MODE_DIRECT, shipTo.delivery_mode) &&
        eq(hqOrd.recipient_name, shipTo.recipient_name) &&
        eq(hqOrd.recipient_phone, shipTo.recipient_phone) &&
        eq(hqOrd.license_plate, shipTo.license_plate) &&
        eq(hqOrd.delivery_company, shipTo.delivery_company) &&
        eq(hqOrd.carrier_address, shipTo.carrier_address) &&
        eq(hqOrd.driver_name, shipTo.driver_name) &&
        eq(hqOrd.vehicle_plate, shipTo.vehicle_plate) &&
        eq(hqOrd.shipping_note, shipTo.shipping_note)
    );
}

async function syncShipToFieldsOnHqOrder(hqOrderId, shipTo, subCompany) {
    if (!hqOrderId || !shipTo) return false;
    await ensureDeliveryModeColumn(pool.hq);
    const subAddr = String((subCompany && subCompany.address) || '').trim();
    await pool.hq.query(
        `UPDATE orders
         SET customer_address = CASE WHEN COALESCE(TRIM(customer_address), '') = '' THEN $1 ELSE customer_address END,
             recipient_name = $2,
             recipient_phone = $3,
             license_plate = $4,
             delivery_company = $5,
             carrier_address = $6,
             driver_name = $7,
             vehicle_plate = $8,
             shipping_note = $9,
             intercompany_delivery_mode = $10
         WHERE id = $11`,
        [
            subAddr,
            shipTo.recipient_name || '',
            shipTo.recipient_phone || '',
            shipTo.license_plate || '',
            shipTo.delivery_company || '',
            shipTo.carrier_address || '',
            shipTo.driver_name || '',
            shipTo.vehicle_plate || '',
            shipTo.shipping_note || '',
            shipTo.delivery_mode || DELIVERY_MODE_DIRECT,
            hqOrderId
        ]
    );
    return true;
}

function formatVnStamp(dateObj = new Date()) {
    const vn = new Date(dateObj.getTime() + 7 * 3600 * 1000);
    const dd = String(vn.getUTCDate()).padStart(2, '0');
    const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
    const hh = String(vn.getUTCHours()).padStart(2, '0');
    const mi = String(vn.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mi} ${dd}/${mm}`;
}

function itemMatchKey(it) {
    const pid = parseInt(it && it.product_id, 10);
    if (Number.isFinite(pid) && pid > 0) return `PID:${pid}`;
    const sku = String((it && it.sku) || '').trim().toUpperCase();
    if (sku) return `SKU:${sku}`;
    const nm = String((it && (it.product_name || it.name)) || '').trim().toLowerCase();
    return `NAME:${nm}`;
}

function aggregateItemsByKey(list) {
    const map = new Map();
    for (const raw of (Array.isArray(list) ? list : [])) {
        const qty = parseFloat(raw.quantity ?? raw.qty) || 0;
        if (qty <= 0) continue;
        const key = itemMatchKey(raw);
        if (map.has(key)) {
            const cur = map.get(key);
            cur.quantity = Number((cur.quantity + qty).toFixed(4));
            cur.qty = cur.quantity;
            cur.total = Math.round(cur.quantity * (cur.price || 0));
        } else {
            const price = Math.round(parseFloat(raw.price ?? raw.unit_price ?? 0) || 0);
            const costPrice = Math.round(parseFloat(raw.cost_price ?? 0) || 0);
            map.set(key, {
                key,
                product_id: raw.product_id ? parseInt(raw.product_id, 10) : null,
                sku: String(raw.sku || '').trim(),
                product_name: String(raw.product_name || raw.name || 'Vật tư').trim(),
                name: String(raw.product_name || raw.name || 'Vật tư').trim(),
                quantity: Number(qty.toFixed(4)),
                qty: Number(qty.toFixed(4)),
                price,
                unit_price: price,
                total: Math.round(qty * price),
                cost_price: costPrice,
                warehouse_id: raw.warehouse_id || null,
                warehouse_name: raw.warehouse_name || null,
                serial_number: raw.serial_number || ''
            });
        }
    }
    return map;
}

function computeItemsDiff(oldList, newList) {
    const oldMap = aggregateItemsByKey(oldList);
    const newMap = aggregateItemsByKey(newList);
    const added = [];
    const removed = [];
    let priceChanged = false;

    for (const [k, nItem] of newMap.entries()) {
        const oItem = oldMap.get(k);
        if (!oItem) {
            added.push({ ...nItem, delta_qty: nItem.quantity });
        } else {
            const diff = Number((nItem.quantity - oItem.quantity).toFixed(4));
            if (diff > 1e-6) {
                added.push({
                    ...nItem,
                    quantity: diff,
                    qty: diff,
                    delta_qty: diff,
                    total: Math.round(diff * (nItem.price || 0))
                });
            } else if (diff < -1e-6) {
                removed.push({
                    ...oItem,
                    quantity: Math.abs(diff),
                    qty: Math.abs(diff),
                    delta_qty: Math.abs(diff)
                });
            }
            if (Math.abs((nItem.price || 0) - (oItem.price || 0)) >= 1) {
                priceChanged = true;
            }
        }
    }

    for (const [k, oItem] of oldMap.entries()) {
        if (!newMap.has(k)) {
            removed.push({ ...oItem, delta_qty: oItem.quantity });
        }
    }

    const parts = [];
    for (const a of added) parts.push(`+${a.delta_qty} ${a.product_name}`);
    for (const r of removed) parts.push(`-${r.delta_qty} ${r.product_name}`);

    return {
        added,
        removed,
        changed: added.length > 0 || removed.length > 0 || priceChanged,
        hasAdditions: added.length > 0,
        hasRemovals: removed.length > 0,
        summaryText: parts.length > 0 ? parts.join(', ') : (priceChanged ? 'Cập nhật đơn giá / thành tiền' : '')
    };
}

function appendSyncLogToNote(existingNote, line) {
    const base = String(existingNote || '').trim();
    const cleanLine = String(line || '').trim();
    if (!cleanLine) return base;
    if (base.includes(cleanLine)) return base;
    const combined = base ? `${base}\n${cleanLine}` : cleanLine;
    return combined.length > 3500 ? combined.slice(-3500) : combined;
}

async function ensureHqSupplierInSubDb(subPool) {
    const existing = await subPool.query(
        `SELECT id, supplier_code, name FROM suppliers
         WHERE UPPER(COALESCE(supplier_code, '')) = $1
            OR COALESCE(tax_code, '') = $2
            OR LOWER(COALESCE(name, '')) LIKE '%điện mặt trời sungo%'
         ORDER BY id ASC LIMIT 1`,
        [HQ_SUPPLIER_CODE, HQ_SUPPLIER_TAX]
    );
    if (existing.rows.length > 0) return existing.rows[0];

    const ins = await subPool.query(
        `INSERT INTO suppliers (supplier_code, name, tax_code, phone, address, note, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
         RETURNING id, supplier_code, name`,
        [
            HQ_SUPPLIER_CODE,
            HQ_SUPPLIER_NAME,
            HQ_SUPPLIER_TAX,
            '0389537893',
            '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
            'Nhà cung cấp nội bộ (Hội sở SUNGO) — tự động tạo khi phát sinh Lệnh Xuất chi nhánh'
        ]
    );
    return ins.rows[0];
}

async function ensureSubCustomerInHqDb(subCompany) {
    const subCode = String(subCompany.code || '').toUpperCase().trim();
    const subName = String(subCompany.name || subCompany.short_name || subCode).trim();
    const subTax = String(subCompany.tax_code || '').trim();
    const subPhone = String(subCompany.phone || '').trim();
    const custCode = `KH-CN-${subCode}`;

    const existing = await pool.hq.query(
        `SELECT id, full_name, name, phone FROM customers
         WHERE UPPER(COALESCE(customer_code, '')) = $1
            OR ($2 <> '' AND COALESCE(tax_code, vat_taxcode, '') = $2)
            OR LOWER(COALESCE(full_name, name, '')) = LOWER($3)
         ORDER BY id ASC LIMIT 1`,
        [custCode, subTax, subName]
    );
    if (existing.rows.length > 0) return existing.rows[0];

    const colsRes = await pool.hq.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'customers'`
    );
    const colSet = new Set(colsRes.rows.map(r => r.column_name));

    const insertCols = [];
    const insertVals = [];
    const add = (col, val) => {
        if (colSet.has(col)) {
            insertCols.push(col);
            insertVals.push(val);
        }
    };
    add('customer_code', custCode);
    add('full_name', subName);
    add('name', subName);
    add('phone', subPhone);
    add('address', subCompany.address || '');
    add('tax_code', subTax);
    add('vat_taxcode', subTax);
    add('vat_company', subName);
    add('customer_type', 'CHI_NHANH');
    add('notes', `Khách hàng nội bộ — Chi nhánh ${subName} (${subCode})`);

    const ph = insertCols.map((_, i) => `$${i + 1}`).join(', ');
    const ins = await pool.hq.query(
        `INSERT INTO customers (${insertCols.join(', ')}) VALUES (${ph}) RETURNING id, full_name, name, phone`,
        insertVals
    );
    return ins.rows[0];
}

async function resolveHqTransferItems(rawItems, subCompany) {
    const pids = [...new Set(rawItems.map(i => parseInt(i.product_id, 10)).filter(Boolean))];
    const skus = [...new Set(rawItems.map(i => String(i.sku || '').trim().toUpperCase()).filter(Boolean))];
    const prodById = new Map();
    const prodBySku = new Map();
    if (pids.length > 0 || skus.length > 0) {
        const pRes = await pool.hq.query(
            `SELECT id, sku, product_name,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price,
                    COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) AS wholesale_price,
                    COALESCE(NULLIF(price_2::text, '')::numeric, 0) AS price_2,
                    COALESCE(NULLIF(price_3::text, '')::numeric, 0) AS price_3,
                    COALESCE(NULLIF(price_4::text, '')::numeric, 0) AS price_4,
                    COALESCE(NULLIF(price_5::text, '')::numeric, 0) AS price_5,
                    COALESCE(NULLIF(price_6::text, '')::numeric, 0) AS price_6
             FROM products
             WHERE ($1::int[] IS NOT NULL AND id = ANY($1::int[]))
                OR ($2::text[] IS NOT NULL AND UPPER(sku) = ANY($2::text[]))`,
            [pids.length ? pids : null, skus.length ? skus : null]
        );
        for (const p of pRes.rows) {
            prodById.set(p.id, p);
            if (p.sku) prodBySku.set(String(p.sku).trim().toUpperCase(), p);
        }
    }

    const rawCostTier = Number(subCompany && subCompany.cost_price_tier);
    const branchTier = (rawCostTier >= 2 && rawCostTier <= 6) ? rawCostTier : 6;
    let totalIntercompany = 0;
    let totalHqCogs = 0;
    const preparedItems = rawItems.map(it => {
        const qty = parseFloat(it.quantity ?? it.qty) || 0;
        const pId = it.product_id ? parseInt(it.product_id, 10) : null;
        const skuUp = String(it.sku || '').trim().toUpperCase();
        const prod = (pId && prodById.get(pId)) || (skuUp && prodBySku.get(skuUp)) || null;
        const hqCost = Math.max(0, Math.round(parseFloat(prod?.import_price || it.cost_price || 0)));
        const tierTransferPrice = prod ? parseFloat(prod[`price_${branchTier}`] || 0) : 0;
        const transferPrice = Math.max(
            0,
            Math.round(
                tierTransferPrice ||
                parseFloat(prod?.wholesale_price || 0) ||
                parseFloat(prod?.price_3 || 0) ||
                hqCost ||
                parseFloat(it.price || 0)
            )
        );
        const lineTotal = Math.round(qty * transferPrice);
        totalIntercompany += lineTotal;
        totalHqCogs += Math.round(qty * hqCost);
        return {
            product_id: prod ? prod.id : pId,
            sku: it.sku || (prod ? prod.sku : ''),
            product_name: it.product_name || (prod ? prod.product_name : 'Vật tư'),
            name: it.product_name || (prod ? prod.product_name : 'Vật tư'),
            quantity: qty,
            qty: qty,
            price: transferPrice,
            unit_price: transferPrice,
            total: lineTotal,
            cost_price: hqCost
        };
    });

    return {
        preparedItems,
        totalIntercompany: Math.round(totalIntercompany),
        totalHqCogs: Math.round(totalHqCogs)
    };
}

async function createHqOrderWithItems({
    hqOrderCode,
    subCompany,
    subName,
    subCode,
    items,
    notes,
    shipTo = null,
    warehouseId = null,
    warehouseName = null,
    status = 'PROCESSING'
}) {
    await ensureDeliveryModeColumn(pool.hq);
    const subCust = await ensureSubCustomerInHqDb(subCompany);
    const totalIntercompany = Math.round(items.reduce((s, it) => s + Math.round((parseFloat(it.quantity) || 0) * (parseFloat(it.price) || 0)), 0));
    const totalHqCogs = Math.round(items.reduce((s, it) => s + Math.round((parseFloat(it.quantity) || 0) * (parseFloat(it.cost_price) || 0)), 0));
    const hqGrossProfit = Math.round(totalIntercompany - totalHqCogs);

    const hqClient = await pool.hq.connect();
    try {
        await hqClient.query('BEGIN');
        const ordIns = await hqClient.query(
            `INSERT INTO orders (
                order_code, customer_id, customer_name, customer_phone, customer_address,
                subtotal_amount, total_amount, cost_of_goods, gross_profit, net_profit,
                status, warehouse_id, warehouse_name, created_at, notes,
                recipient_name, recipient_phone, license_plate,
                delivery_company, carrier_address, driver_name, vehicle_plate, shipping_note,
                intercompany_delivery_mode
             ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10,
                $11, $12, $13, NOW(), $14,
                $15, $16, $17,
                $18, $19, $20, $21, $22,
                $23
             ) RETURNING id, order_code, status, customer_id`,
            [
                hqOrderCode,
                subCust.id,
                `${subName} (${subCode})`,
                subCompany.phone || subCust.phone || '',
                subCompany.address || '',
                totalIntercompany,
                totalIntercompany,
                totalHqCogs,
                hqGrossProfit,
                hqGrossProfit,
                status,
                warehouseId || null,
                warehouseName || null,
                notes,
                (shipTo && shipTo.recipient_name) || '',
                (shipTo && shipTo.recipient_phone) || '',
                (shipTo && shipTo.license_plate) || '',
                (shipTo && shipTo.delivery_company) || '',
                (shipTo && shipTo.carrier_address) || '',
                (shipTo && shipTo.driver_name) || '',
                (shipTo && shipTo.vehicle_plate) || '',
                (shipTo && shipTo.shipping_note) || '',
                (shipTo && shipTo.delivery_mode) || DELIVERY_MODE_DIRECT
            ]
        );
        const newHqOrder = ordIns.rows[0];
        for (const it of items) {
            const lineTotal = Math.round((parseFloat(it.quantity) || 0) * (parseFloat(it.price) || 0));
            await hqClient.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price, warehouse_id, warehouse_name)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [
                    newHqOrder.id,
                    it.product_id || null,
                    it.sku || '',
                    it.product_name || it.name || 'Vật tư',
                    parseFloat(it.quantity) || 0,
                    parseFloat(it.price) || 0,
                    lineTotal,
                    parseFloat(it.cost_price) || 0,
                    warehouseId || null,
                    warehouseName || null
                ]
            );
            if (it.product_id && (parseFloat(it.quantity) || 0) > 0 && warehouseId) {
                await fifoInventory.adjustProductStock(hqClient, it.product_id, -(parseFloat(it.quantity) || 0), warehouseId).catch(() => {});
            }
        }
        if (subCust.id) {
            await customerDebt.syncCustomerBalance(hqClient, subCust.id).catch(() => {});
        }
        await hqClient.query('COMMIT');
        return { ...newHqOrder, total_amount: totalIntercompany };
    } catch (err) {
        await hqClient.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        hqClient.release();
    }
}

async function updateOpenHqOrderInPlace({ hqOrder, newItems, syncLogLine, revertPackedIfAdded = true, shipTo = null }) {
    await ensureDeliveryModeColumn(pool.hq);
    const hqClient = await pool.hq.connect();
    try {
        await hqClient.query('BEGIN');
        const lockedOrdRes = await hqClient.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [hqOrder.id]);
        const curOrd = lockedOrdRes.rows[0];
        if (!curOrd) {
            await hqClient.query('ROLLBACK');
            return { updated: false, reason: 'HQ_ORDER_MISSING' };
        }
        const curStatus = String(curOrd.status || 'PROCESSING').toUpperCase();
        if (!HQ_OPEN_STATUSES.has(curStatus)) {
            await hqClient.query('ROLLBACK');
            return { updated: false, reason: 'HQ_ORDER_NOT_OPEN', status: curStatus };
        }

        const oldItemsRes = await hqClient.query(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [curOrd.id]);
        const oldItems = oldItemsRes.rows || [];
        const diff = computeItemsDiff(oldItems, newItems);

        if (!diff.changed) {
            await hqClient.query('ROLLBACK');
            return { updated: false, reason: 'NO_CHANGES', diff };
        }

        // Map bảo toàn warehouse_id / warehouse_name / serial_number cho các dòng hàng cũ
        const oldMetaByKey = new Map();
        for (const oi of oldItems) {
            const k = itemMatchKey(oi);
            if (!oldMetaByKey.has(k)) {
                oldMetaByKey.set(k, {
                    warehouse_id: oi.warehouse_id || curOrd.warehouse_id || null,
                    warehouse_name: oi.warehouse_name || curOrd.warehouse_name || null,
                    serial_number: oi.serial_number || ''
                });
            }
        }
        const fallbackWhId = curOrd.warehouse_id || (oldItems[0] && oldItems[0].warehouse_id) || null;
        const fallbackWhName = curOrd.warehouse_name || (oldItems[0] && oldItems[0].warehouse_name) || null;

        // Điều chỉnh tồn kho HQ theo đúng delta nếu đơn đã gắn kho
        if (fallbackWhId) {
            const oldAgg = aggregateItemsByKey(oldItems);
            const newAgg = aggregateItemsByKey(newItems);
            const allKeys = new Set([...oldAgg.keys(), ...newAgg.keys()]);
            for (const k of allKeys) {
                const o = oldAgg.get(k);
                const n = newAgg.get(k);
                const pid = (n && n.product_id) || (o && o.product_id);
                if (!pid) continue;
                const oldQ = o ? o.quantity : 0;
                const newQ = n ? n.quantity : 0;
                const delta = Number((oldQ - newQ).toFixed(4));
                const whId = (o && o.warehouse_id) || fallbackWhId;
                if (Math.abs(delta) > 1e-6 && whId) {
                    await fifoInventory.adjustProductStock(hqClient, pid, delta, whId).catch(() => {});
                }
            }
        }

        // Ghi lại order_items mới cho đơn HQ
        await hqClient.query(`DELETE FROM order_items WHERE order_id = $1`, [curOrd.id]);

        let newSubtotal = 0;
        let newCogs = 0;
        for (const it of newItems) {
            const qty = parseFloat(it.quantity) || 0;
            const price = Math.round(parseFloat(it.price) || 0);
            const costPrice = Math.round(parseFloat(it.cost_price) || 0);
            const lineTotal = Math.round(qty * price);
            newSubtotal += lineTotal;
            newCogs += Math.round(qty * costPrice);

            const prev = oldMetaByKey.get(itemMatchKey(it));
            const whId = (prev && prev.warehouse_id) || fallbackWhId || null;
            const whName = (prev && prev.warehouse_name) || fallbackWhName || null;
            const serial = (prev && prev.serial_number) || '';

            await hqClient.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price, warehouse_id, warehouse_name, serial_number)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                [curOrd.id, it.product_id || null, it.sku || '', it.product_name || it.name || 'Vật tư', qty, price, lineTotal, costPrice, whId, whName, serial]
            );
        }

        const shipFee = Math.round(parseFloat(curOrd.shipping_fee) || 0);
        const newTotal = Math.round(newSubtotal + shipFee);
        const newGrossProfit = Math.round(newTotal - newCogs);

        // Nếu kho đã bấm "Soạn xong" (PACKED) hoặc "Đã giao" (SHIPPED) nhưng chi nhánh lại thêm hàng / tăng SL -> tự chuyển lại SHIPPING_CMD để kho soạn xuất bù!
        let nextStatus = curStatus;
        let revertedFromPacked = false;
        if (revertPackedIfAdded && (curStatus === 'PACKED' || curStatus === 'SHIPPED') && diff.hasAdditions) {
            nextStatus = 'SHIPPING_CMD';
            revertedFromPacked = true;
        }

        const nextNotes = appendSyncLogToNote(curOrd.notes, syncLogLine);
        await hqClient.query(
            `UPDATE orders
             SET subtotal_amount = $1,
                 total_amount = $2,
                 cost_of_goods = $3,
                 gross_profit = $4,
                 net_profit = $5,
                 status = $6,
                 notes = $7,
                 recipient_name = COALESCE($9, recipient_name),
                 recipient_phone = COALESCE($10, recipient_phone),
                 license_plate = COALESCE($11, license_plate),
                 delivery_company = COALESCE($12, delivery_company),
                 carrier_address = COALESCE($13, carrier_address),
                 driver_name = COALESCE($14, driver_name),
                 vehicle_plate = COALESCE($15, vehicle_plate),
                 shipping_note = COALESCE($16, shipping_note),
                 intercompany_delivery_mode = COALESCE($17, intercompany_delivery_mode)
             WHERE id = $8`,
            [
                newSubtotal, newTotal, newCogs, newGrossProfit, newGrossProfit, nextStatus, nextNotes, curOrd.id,
                shipTo ? (shipTo.recipient_name || '') : null,
                shipTo ? (shipTo.recipient_phone || '') : null,
                shipTo ? (shipTo.license_plate || '') : null,
                shipTo ? (shipTo.delivery_company || '') : null,
                shipTo ? (shipTo.carrier_address || '') : null,
                shipTo ? (shipTo.driver_name || '') : null,
                shipTo ? (shipTo.vehicle_plate || '') : null,
                shipTo ? (shipTo.shipping_note || '') : null,
                shipTo ? (shipTo.delivery_mode || DELIVERY_MODE_DIRECT) : null
            ]
        );

        if (curOrd.customer_id) {
            await customerDebt.syncCustomerBalance(hqClient, curOrd.customer_id).catch(() => {});
        }
        await hqClient.query('COMMIT');
        return {
            updated: true,
            hq_order_id: curOrd.id,
            hq_order_code: curOrd.order_code,
            status: nextStatus,
            reverted_from_packed: revertedFromPacked,
            total_amount: newTotal,
            diff
        };
    } catch (err) {
        await hqClient.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        hqClient.release();
    }
}

async function cancelOpenHqOrder(hqOrder, cancelNote) {
    const hqClient = await pool.hq.connect();
    try {
        await hqClient.query('BEGIN');
        const locked = await hqClient.query(`SELECT * FROM orders WHERE id = $1 FOR UPDATE`, [hqOrder.id]);
        const curOrd = locked.rows[0];
        if (!curOrd) {
            await hqClient.query('ROLLBACK');
            return { cancelled: false, reason: 'MISSING' };
        }
        const curStatus = String(curOrd.status || '').toUpperCase();
        if (curStatus === 'CANCELLED' || curStatus === 'RETURNED') {
            await hqClient.query('ROLLBACK');
            return { cancelled: false, alreadyCancelled: true };
        }
        if (HQ_LOCKED_CANCEL_STATUSES.has(curStatus)) {
            await hqClient.query('ROLLBACK');
            return { cancelled: false, alreadyShipped: true, status: curStatus };
        }

        // Hoàn tồn kho HQ nếu đơn đã có gán kho
        const oiRes = await hqClient.query(`SELECT product_id, quantity, warehouse_id FROM order_items WHERE order_id = $1`, [curOrd.id]);
        for (const oi of oiRes.rows) {
            const whId = oi.warehouse_id || curOrd.warehouse_id;
            if (oi.product_id && (parseFloat(oi.quantity) || 0) > 0 && whId) {
                await fifoInventory.adjustProductStock(hqClient, oi.product_id, +(parseFloat(oi.quantity) || 0), whId).catch(() => {});
            }
        }

        const nextNotes = appendSyncLogToNote(curOrd.notes, cancelNote);
        await hqClient.query(`UPDATE orders SET status = 'CANCELLED', notes = $1 WHERE id = $2`, [nextNotes, curOrd.id]);
        if (curOrd.customer_id) {
            await customerDebt.syncCustomerBalance(hqClient, curOrd.customer_id).catch(() => {});
        }
        await hqClient.query('COMMIT');
        return { cancelled: true, hq_order_code: curOrd.order_code };
    } catch (err) {
        await hqClient.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        hqClient.release();
    }
}

async function syncSubsidiaryOrderToHq({
    subPool,
    subCompany,
    orderId,
    actorUser,
    allowAnyStatus = false,
    syncExisting = false,
    sourceLabel = ''
}) {
    if (!subCompany || subCompany.is_hq || !subCompany.code || String(subCompany.code).toUpperCase() === 'HQ') {
        return { skipped: true, reason: 'NOT_SUBSIDIARY' };
    }
    if (!subPool || typeof subPool.query !== 'function' || !orderId) {
        return { skipped: true, reason: 'INVALID_ARGS' };
    }

    const subCode = String(subCompany.code).toUpperCase().trim();
    const subName = String(subCompany.name || subCompany.short_name || subCode).trim();
    const actorName = actorUser ? (actorUser.full_name || actorUser.name || actorUser.username || subName) : subName;

    await Promise.all([ensureDeliveryModeColumn(pool.hq), ensureDeliveryModeColumn(subPool)]);

    // 1. Đọc đơn hàng từ DB chi nhánh
    const ordRes = await subPool.query(`SELECT * FROM orders WHERE id = $1 LIMIT 1`, [orderId]);
    if (!ordRes.rows.length) return { skipped: true, reason: 'ORDER_NOT_FOUND' };
    const order = ordRes.rows[0];
    const orderStatus = String(order.status || '').toUpperCase().trim();

    const poCode = `PO-HQ-${order.order_code}`;
    const hqOrderCode = `IC-${subCode}-${order.order_code}`;

    // Kiểm tra xem đã có PO hoặc Đơn nội bộ HQ liên kết với đơn chi nhánh này chưa
    const [existPosRes, existHqOrdersRes] = await Promise.all([
        subPool.query(
            `SELECT * FROM purchases WHERE po_code = $1 OR po_code LIKE $2 ORDER BY id ASC`,
            [poCode, `${poCode}-BS%`]
        ),
        pool.hq.query(
            `SELECT * FROM orders WHERE order_code = $1 OR order_code LIKE $2 ORDER BY id ASC`,
            [hqOrderCode, `${hqOrderCode}-BS%`]
        )
    ]);

    const existingPos = existPosRes.rows || [];
    const existingHqOrders = existHqOrdersRes.rows || [];
    const hasExistingLinks = existingPos.length > 0 || existingHqOrders.length > 0;

    // -------------------------------------------------------------------------
    // NHÁNH A: ĐƠN CHI NHÁNH BỊ HỦY / TRẢ HÀNG -> ĐỒNG BỘ HỦY PO & ĐƠN HỘI SỞ
    // -------------------------------------------------------------------------
    if (orderStatus === 'CANCELLED' || orderStatus === 'RETURNED') {
        if (!hasExistingLinks) {
            return { skipped: true, reason: 'CANCELLED_WITHOUT_LINK' };
        }
        const stamp = formatVnStamp();
        const cancelNote = `❌ [ĐỒNG BỘ HỦY ĐƠN CN ${stamp}] Chi nhánh ${subName} đã chuyển đơn ${order.order_code} sang ${orderStatus} (bởi ${actorName}).`;
        const cancelledPos = [];
        const cancelledHq = [];
        const alreadyShippedHq = [];

        for (const po of existingPos) {
            const stUp = String(po.status || '').toUpperCase().trim();
            if (!PO_RECEIVED_STATUSES.has(stUp) && stUp !== 'ĐÃ HỦY' && stUp !== 'CANCELLED') {
                await subPool.query(
                    `UPDATE purchases SET status = 'Đã Hủy', note = $1, updated_at = NOW() WHERE id = $2`,
                    [appendSyncLogToNote(po.note, cancelNote), po.id]
                );
                cancelledPos.push(po.po_code);
            }
        }

        for (const hqOrd of existingHqOrders) {
            const resCancel = await cancelOpenHqOrder(hqOrd, cancelNote);
            if (resCancel.cancelled) cancelledHq.push(hqOrd.order_code);
            else if (resCancel.alreadyShipped) alreadyShippedHq.push(hqOrd.order_code);
        }

        if (cancelledHq.length > 0 || alreadyShippedHq.length > 0) {
            try {
                await notificationService.createNotification({
                    type: 'ORDER',
                    title: alreadyShippedHq.length > 0
                        ? `🚨 Chi nhánh ${subName} HỦY đơn ĐÃ GIAO: ${alreadyShippedHq.join(', ')}`
                        : `❌ Chi nhánh ${subName} đã HỦY đơn nội bộ: ${cancelledHq.join(', ')}`,
                    body: alreadyShippedHq.length > 0
                        ? `Đơn CN ${order.order_code} đã hủy nhưng Hội sở đã xuất giao ${alreadyShippedHq.join(', ')} — cần liên hệ xử lý thu hồi/trả hàng!`
                        : `Kho Hội sở ngừng soạn hàng cho ${cancelledHq.join(', ')} (PO chi nhánh đã tự hủy).`,
                    link: '#sale-orders',
                    sender_id: actorUser ? actorUser.id : null,
                    sender_name: actorName,
                    target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                    data: { sub_company_code: subCode, sub_order_code: order.order_code, cancelled_hq: cancelledHq, already_shipped_hq: alreadyShippedHq }
                });
            } catch (_) {}
        }

        return {
            skipped: false,
            action: 'CANCELLED_SYNC',
            po_code: poCode,
            hq_order_code: hqOrderCode,
            cancelled_pos: cancelledPos,
            cancelled_hq_orders: cancelledHq,
            already_shipped_hq_orders: alreadyShippedHq,
            message: alreadyShippedHq.length > 0
                ? `⚠️ Đã hủy đơn CN nhưng đơn Hội sở ${alreadyShippedHq.join(', ')} đã xuất giao — đã báo khẩn Hội sở xử lý trả hàng!`
                : (cancelledHq.length > 0 ? `✅ Đã tự động hủy PO & Đơn Hội sở ${cancelledHq.join(', ')}!` : '')
        };
    }

    // Nếu chưa có liên kết nào và trạng thái chưa phải Lệnh Xuất -> chưa tạo mới
    if (!hasExistingLinks && !allowAnyStatus && orderStatus !== 'SHIPPING_CMD') {
        return { skipped: true, reason: 'STATUS_NOT_SHIPPING_CMD' };
    }
    // Nếu có gọi từ PUT sửa đơn nhưng chưa có liên kết và chưa đến bước Lệnh Xuất -> bỏ qua
    if (!hasExistingLinks && syncExisting && !allowAnyStatus && orderStatus !== 'SHIPPING_CMD') {
        return { skipped: true, reason: 'STATUS_NOT_SHIPPING_CMD' };
    }

    // 2. Đọc danh sách vật tư mới nhất của đơn chi nhánh (bỏ dòng nhân công LABOR-EPC)
    const itemsRes = await subPool.query(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [orderId]);
    const rawItems = (itemsRes.rows || []).filter(i => String(i.sku || '').toUpperCase() !== 'LABOR-EPC');
    if (rawItems.length === 0) {
        return { skipped: true, reason: 'NO_ITEMS' };
    }

    const { preparedItems, totalIntercompany, totalHqCogs } = await resolveHqTransferItems(rawItems, subCompany);
    const shipTo = await resolveSubsidiaryShipTo(subPool, order, subCompany);
    const stamp = formatVnStamp();

    // -------------------------------------------------------------------------
    // NHÁNH B: TẠO MỚI LẦN ĐẦU (Chưa có PO gốc &/hoặc chưa có Đơn HQ gốc)
    // -------------------------------------------------------------------------
    const basePo = existingPos.find(p => p.po_code === poCode) || null;
    const baseHq = existingHqOrders.find(o => o.order_code === hqOrderCode) || null;

    if (!basePo && !baseHq) {
        const hqSup = await ensureHqSupplierInSubDb(subPool);
        const originText = sourceLabel || `Lệnh Xuất đơn hàng ${order.order_code}`;
        const poNote = `Tự động sinh từ ${originText} (Đơn: ${order.order_code} • KH: ${order.customer_name || '---'} • Đơn nội bộ HQ: ${hqOrderCode})`;

        const poIns = await subPool.query(
            `INSERT INTO purchases (
                po_code, supplier_id, supplier_name, note, status, items, docs,
                total_amount, items_amount, shipping_fee, other_fee, fee_notes, total_cost,
                created_at, updated_at
             ) VALUES (
                $1, $2, $3, $4, 'Chờ Giao Hàng', $5::jsonb, '{}'::jsonb,
                $6, $6, 0, 0, '', $6, NOW(), NOW()
             ) RETURNING id, po_code`,
            [poCode, hqSup.id, hqSup.name || HQ_SUPPLIER_NAME, poNote, JSON.stringify(preparedItems), totalIntercompany]
        );
        const createdPo = poIns.rows[0];

        const modeDesc = shipTo.delivery_mode === DELIVERY_MODE_BRANCH_WH ? 'Giao về kho chi nhánh' : 'Giao thẳng khách';
        const hqNotes = `Đơn nội bộ tự động từ chi nhánh ${subName} (${subCode}) | ${modeDesc} | Đơn CN: ${order.order_code} | PO CN: ${poCode} | KH cuối: ${shipTo.end_customer_name}${shipTo.end_customer_phone ? ' (' + shipTo.end_customer_phone + ')' : ''}${shipTo.end_customer_address ? ' | Đ/C: ' + shipTo.end_customer_address : ''}`;
        const createdHqOrder = await createHqOrderWithItems({
            hqOrderCode,
            subCompany,
            subName,
            subCode,
            items: preparedItems,
            notes: hqNotes,
            shipTo,
            warehouseId: order.warehouse_id || null,
            warehouseName: order.warehouse_name || null,
            status: 'PROCESSING'
        });

        try {
            const fmtAmt = new Intl.NumberFormat('vi-VN').format(totalIntercompany);
            await notificationService.createNotification({
                type: 'ORDER',
                title: `🏢 Đơn nội bộ mới từ ${subName}: ${hqOrderCode}`,
                body: `Lệnh xuất ${order.order_code} • PO: ${poCode} • ${preparedItems.length} mặt hàng • ${fmtAmt} đ (Đang xử lý)`,
                link: '#sale-orders',
                sender_id: actorUser ? actorUser.id : null,
                sender_name: actorName,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                data: {
                    hq_order_id: createdHqOrder.id,
                    hq_order_code: hqOrderCode,
                    sub_company_code: subCode,
                    sub_order_code: order.order_code,
                    sub_po_code: poCode
                }
            });
        } catch (nErr) {
            console.warn('[IntercompanyOrder] Notification warning:', nErr.message);
        }

        return {
            skipped: false,
            action: 'CREATED',
            po_code: createdPo.po_code,
            hq_order_code: createdHqOrder.order_code,
            created_po: true,
            created_hq_order: true,
            message: `Đã tự động tạo PO ${createdPo.po_code} & Đơn Hội sở ${createdHqOrder.order_code} (Đang xử lý)`
        };
    }

    // -------------------------------------------------------------------------
    // NHÁNH C: ĐÃ CÓ PO / ĐƠN HỘI SỞ -> ĐỒNG BỘ MỌI THAY ĐỔI KHI CHI NHÁNH SỬA ĐƠN!
    // -------------------------------------------------------------------------
    let updatedPo = false;
    let createdSuppPo = null;
    let updatedHqOrder = false;
    let createdSuppHqOrder = null;
    let revertedFromPacked = false;
    let warningMsg = '';

    // 1. Lấy tất cả items hiện có trên toàn bộ đơn HQ chưa hủy (đơn gốc + các đơn bổ sung -BS trước đó)
    const activeHqOrders = existingHqOrders.filter(o => !['CANCELLED', 'RETURNED'].includes(String(o.status || '').toUpperCase()));
    const hqItemsByOrderId = new Map();
    const allCoveredHqItems = [];
    for (const ho of activeHqOrders) {
        const oiRes = await pool.hq.query(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY id ASC`, [ho.id]);
        hqItemsByOrderId.set(ho.id, oiRes.rows || []);
        allCoveredHqItems.push(...(oiRes.rows || []));
    }

    const overallDiff = computeItemsDiff(allCoveredHqItems, preparedItems);

    // 2. Đồng bộ PO mua hàng bên chi nhánh (luôn khớp 100% với đơn hàng chi nhánh!)
    if (basePo) {
        const poStUp = String(basePo.status || '').toUpperCase().trim();
        const oldPoItems = Array.isArray(basePo.items) ? basePo.items : [];
        const poDiff = computeItemsDiff(oldPoItems, preparedItems);

        if (!PO_RECEIVED_STATUSES.has(poStUp)) {
            if (poDiff.changed || poStUp === 'ĐÃ HỦY') {
                const shipFee = Math.round(parseFloat(basePo.shipping_fee) || 0);
                const otherFee = Math.round(parseFloat(basePo.other_fee) || 0);
                const newTotal = totalIntercompany + shipFee + otherFee;
                const poSyncLine = `🔄 [ĐỒNG BỘ SỬA ĐƠN ${stamp}] ${poDiff.summaryText || 'Cập nhật mặt hàng'} (bởi ${actorName})`;
                await subPool.query(
                    `UPDATE purchases
                     SET items = $1::jsonb,
                         items_amount = $2,
                         total_amount = $3,
                         total_cost = $3,
                         status = CASE WHEN status = 'Đã Hủy' THEN 'Chờ Giao Hàng' ELSE status END,
                         note = $4,
                         updated_at = NOW()
                     WHERE id = $5`,
                    [JSON.stringify(preparedItems), totalIntercompany, newTotal, appendSyncLogToNote(basePo.note, poSyncLine), basePo.id]
                );
                updatedPo = true;
            }
        } else if (overallDiff.hasAdditions) {
            // PO gốc đã nhập kho rồi -> tạo PO bổ sung cho phần hàng thêm mới
            const nextBsNum = existingPos.filter(p => p.po_code.startsWith(`${poCode}-BS`)).length + 1;
            const suppPoCode = `${poCode}-BS${nextBsNum}`;
            const hqSup = await ensureHqSupplierInSubDb(subPool);
            const suppTotal = Math.round(overallDiff.added.reduce((s, it) => s + Math.round((it.quantity || 0) * (it.price || 0)), 0));
            const suppNote = `🔄 PO bổ sung tự động (${stamp}) do CN sửa đơn ${order.order_code} sau khi PO gốc đã nhập kho: ${overallDiff.added.map(a => `+${a.delta_qty} ${a.product_name}`).join(', ')}`;
            const insSupp = await subPool.query(
                `INSERT INTO purchases (
                    po_code, supplier_id, supplier_name, note, status, items, docs,
                    total_amount, items_amount, shipping_fee, other_fee, fee_notes, total_cost,
                    created_at, updated_at
                 ) VALUES (
                    $1, $2, $3, $4, 'Chờ Giao Hàng', $5::jsonb, '{}'::jsonb,
                    $6, $6, 0, 0, '', $6, NOW(), NOW()
                 ) RETURNING id, po_code`,
                [suppPoCode, hqSup.id, hqSup.name || HQ_SUPPLIER_NAME, suppNote, JSON.stringify(overallDiff.added), suppTotal]
            );
            createdSuppPo = insSupp.rows[0];
        }
    } else {
        // Thiếu PO gốc (trường hợp dữ liệu cũ chỉ có đơn HQ) -> bù PO gốc
        const hqSup = await ensureHqSupplierInSubDb(subPool);
        const poNote = `Tự động đồng bộ PO từ đơn chi nhánh ${order.order_code} (Đơn HQ: ${hqOrderCode})`;
        await subPool.query(
            `INSERT INTO purchases (
                po_code, supplier_id, supplier_name, note, status, items, docs,
                total_amount, items_amount, shipping_fee, other_fee, fee_notes, total_cost,
                created_at, updated_at
             ) VALUES (
                $1, $2, $3, $4, 'Chờ Giao Hàng', $5::jsonb, '{}'::jsonb,
                $6, $6, 0, 0, '', $6, NOW(), NOW()
             )`,
            [poCode, hqSup.id, hqSup.name || HQ_SUPPLIER_NAME, poNote, JSON.stringify(preparedItems), totalIntercompany]
        );
        updatedPo = true;
    }

    // 3. Đồng bộ Đơn Hàng trên Hội Sở!
    if (!baseHq) {
        // Chưa có đơn HQ gốc -> tạo mới luôn
        const modeDesc = shipTo.delivery_mode === DELIVERY_MODE_BRANCH_WH ? 'Giao về kho chi nhánh' : 'Giao thẳng khách';
        const hqNotes = `Đơn nội bộ tự động từ chi nhánh ${subName} (${subCode}) | ${modeDesc} | Đơn CN: ${order.order_code} | PO CN: ${poCode} | KH cuối: ${shipTo.end_customer_name}${shipTo.end_customer_phone ? ' (' + shipTo.end_customer_phone + ')' : ''}${shipTo.end_customer_address ? ' | Đ/C: ' + shipTo.end_customer_address : ''}`;
        const created = await createHqOrderWithItems({
            hqOrderCode,
            subCompany,
            subName,
            subCode,
            items: preparedItems,
            notes: hqNotes,
            shipTo,
            warehouseId: order.warehouse_id || null,
            warehouseName: order.warehouse_name || null,
            status: 'PROCESSING'
        });
        updatedHqOrder = true;
        return {
            skipped: false,
            action: 'CREATED_MISSING_HQ',
            po_code: poCode,
            hq_order_code: created.order_code,
            updated_po: updatedPo,
            created_hq_order: true,
            message: `Đã đồng bộ PO ${poCode} & tạo Đơn Hội sở ${created.order_code}`
        };
    }

    const baseHqStatus = String(baseHq.status || 'PROCESSING').toUpperCase();
    const isBaseHqOpen = HQ_OPEN_STATUSES.has(baseHqStatus);

    if (isBaseHqOpen && activeHqOrders.length === 1) {
        // TRƯỜNG HỢP 1: Đơn Hội sở CHƯA HOÀN TẤT -> cập nhật trực tiếp toàn bộ mặt hàng + tồn kho + công nợ + thông tin giao nhận Ship-To!
        if (overallDiff.changed) {
            const syncLine = `⚠️ [ĐỒNG BỘ SỬA ĐƠN CN ${stamp}] ${overallDiff.summaryText} (bởi ${actorName})`;
            const updRes = await updateOpenHqOrderInPlace({
                hqOrder: baseHq,
                newItems: preparedItems,
                syncLogLine: syncLine,
                revertPackedIfAdded: true,
                shipTo
            });
            if (updRes.updated) {
                updatedHqOrder = true;
                revertedFromPacked = Boolean(updRes.reverted_from_packed);
                try {
                    const fmtAmt = new Intl.NumberFormat('vi-VN').format(updRes.total_amount || totalIntercompany);
                    await notificationService.createNotification({
                        type: 'ORDER',
                        title: `⚠️ Chi nhánh ${subName} vừa SỬA đơn ${baseHq.order_code}`,
                        body: `Thay đổi: ${overallDiff.summaryText} • Tổng mới: ${fmtAmt} đ${revertedFromPacked ? ' • Đã tự chuyển lại Lệnh Xuất để kho soạn bổ sung!' : ''}`,
                        link: '#sale-orders',
                        sender_id: actorUser ? actorUser.id : null,
                        sender_name: actorName,
                        target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                        data: {
                            hq_order_id: baseHq.id,
                            hq_order_code: baseHq.order_code,
                            sub_company_code: subCode,
                            sub_order_code: order.order_code,
                            diff_summary: overallDiff.summaryText,
                            reverted_from_packed: revertedFromPacked
                        }
                    });
                } catch (_) {}
            }
        } else if (isShipToDifferent(baseHq, shipTo)) {
            // Chỉ thay đổi thông tin người nhận / địa chỉ giao / chành xe / chế độ giao hàng -> đồng bộ Ship-To ngay!
            await syncShipToFieldsOnHqOrder(baseHq.id, shipTo, subCompany);
            updatedHqOrder = true;
        }
    } else if (overallDiff.changed) {
        // TRƯỜNG HỢP 2: Đơn HQ gốc ĐÃ GIAO (SHIPPED / COMPLETED) -> giữ nguyên chứng từ đã giao & xử lý phần chênh lệch!
        const openSuppOrder = activeHqOrders.find(o => o.id !== baseHq.id && HQ_OPEN_STATUSES.has(String(o.status || '').toUpperCase()));

        if (overallDiff.hasAdditions) {
            if (openSuppOrder) {
                // Cộng dồn phần thêm mới vào đơn bổ sung đang mở (tránh đẻ nhiều đơn BS nhỏ lẻ)
                const curSuppItems = hqItemsByOrderId.get(openSuppOrder.id) || [];
                const mergedMap = aggregateItemsByKey([...curSuppItems, ...overallDiff.added]);
                const mergedItems = Array.from(mergedMap.values());
                const addText = overallDiff.added.map(a => `+${a.delta_qty} ${a.product_name}`).join(', ');
                const updSupp = await updateOpenHqOrderInPlace({
                    hqOrder: openSuppOrder,
                    newItems: mergedItems,
                    syncLogLine: `⚠️ [CẬP NHẬT BỔ SUNG ${stamp}] ${addText} (bởi ${actorName})`,
                    revertPackedIfAdded: true
                });
                if (updSupp.updated) {
                    updatedHqOrder = true;
                    revertedFromPacked = Boolean(updSupp.reverted_from_packed);
                }
            } else {
                // Tạo mới Đơn Bổ Sung `IC-<subCode>-<order_code>-BS<n>` chứa ĐÚNG các mặt hàng chi nhánh vừa thêm!
                const nextBsNum = existingHqOrders.filter(o => o.order_code.startsWith(`${hqOrderCode}-BS`)).length + 1;
                const suppHqCode = `${hqOrderCode}-BS${nextBsNum}`;
                const addText = overallDiff.added.map(a => `+${a.delta_qty} ${a.product_name}`).join(', ');
                const suppNotes = `⚠️ ĐƠN BỔ SUNG TỰ ĐỘNG (${stamp}) — Chi nhánh ${subName} (${subCode}) thêm hàng sau khi HQ đã giao đơn gốc ${hqOrderCode} | Đơn CN: ${order.order_code} | PO CN: ${createdSuppPo ? createdSuppPo.po_code : poCode} | KH cuối: ${order.customer_name || '---'}${order.customer_phone ? ' (' + order.customer_phone + ')' : ''} | Bổ sung: ${addText}`;

                createdSuppHqOrder = await createHqOrderWithItems({
                    hqOrderCode: suppHqCode,
                    subCompany,
                    subName,
                    subCode,
                    items: overallDiff.added,
                    notes: suppNotes,
                    shipTo,
                    warehouseId: baseHq.warehouse_id || order.warehouse_id || null,
                    warehouseName: baseHq.warehouse_name || order.warehouse_name || null,
                    status: 'PROCESSING'
                });

                try {
                    const fmtAmt = new Intl.NumberFormat('vi-VN').format(createdSuppHqOrder.total_amount || 0);
                    await notificationService.createNotification({
                        type: 'ORDER',
                        title: `🚨 ĐƠN BỔ SUNG THIẾU HÀNG từ ${subName}: ${suppHqCode}`,
                        body: `Đơn gốc ${hqOrderCode} đã giao trước đó. Chi nhánh vừa thêm: ${addText} (${fmtAmt} đ) → Đã tự tạo đơn bổ sung ${suppHqCode} để kho xuất bù!`,
                        link: '#sale-orders',
                        sender_id: actorUser ? actorUser.id : null,
                        sender_name: actorName,
                        target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                        data: {
                            hq_order_id: createdSuppHqOrder.id,
                            hq_order_code: suppHqCode,
                            base_hq_order_code: hqOrderCode,
                            sub_company_code: subCode,
                            sub_order_code: order.order_code,
                            added_summary: addText
                        }
                    });
                } catch (_) {}
            }
        }

        if (overallDiff.hasRemovals) {
            const remText = overallDiff.removed.map(r => `-${r.delta_qty} ${r.product_name}`).join(', ');
            warningMsg = `Lưu ý: Đơn gốc ${hqOrderCode} đã giao trước đó — phần giảm hàng (${remText}) cần liên hệ kho Hội sở để xử lý trả hàng!`;
            try {
                await notificationService.createNotification({
                    type: 'ORDER',
                    title: `⚠️ Chi nhánh ${subName} GIẢM HÀNG sau khi HQ đã giao ${hqOrderCode}`,
                    body: `Đơn CN ${order.order_code} giảm: ${remText} (bởi ${actorName}) — cần kho/kế toán Hội sở đối soát trả hàng.`,
                    link: '#sale-orders',
                    sender_id: actorUser ? actorUser.id : null,
                    sender_name: actorName,
                    target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                    data: { base_hq_order_code: hqOrderCode, sub_company_code: subCode, sub_order_code: order.order_code, removed_summary: remText }
                });
            } catch (_) {}
        }
    }

    const msgParts = [];
    if (updatedPo) msgParts.push(`đã đồng bộ lại PO ${poCode}`);
    if (createdSuppPo) msgParts.push(`đã tạo PO bổ sung ${createdSuppPo.po_code}`);
    if (updatedHqOrder) msgParts.push(`đã đồng bộ lại Đơn Hội sở ${baseHq.order_code}${revertedFromPacked ? ' (chuyển lại Lệnh Xuất để kho soạn bù)' : ''}`);
    if (createdSuppHqOrder) msgParts.push(`đơn gốc ${hqOrderCode} đã giao nên đã tự tạo Đơn Bổ Sung ${createdSuppHqOrder.order_code} cho phần hàng mới thêm`);
    if (warningMsg) msgParts.push(warningMsg);

    return {
        skipped: false,
        action: createdSuppHqOrder ? 'CREATED_SUPPLEMENTARY' : (updatedHqOrder || updatedPo ? 'UPDATED' : 'UNCHANGED'),
        po_code: createdSuppPo ? createdSuppPo.po_code : poCode,
        hq_order_code: createdSuppHqOrder ? createdSuppHqOrder.order_code : hqOrderCode,
        updated_po: updatedPo,
        created_supplementary_po: Boolean(createdSuppPo),
        updated_hq_order: updatedHqOrder,
        created_supplementary_hq_order: Boolean(createdSuppHqOrder),
        reverted_from_packed: revertedFromPacked,
        diff_summary: overallDiff.summaryText,
        warning: warningMsg || undefined,
        message: msgParts.length > 0 ? (`🔄 Đồng bộ Hội sở: ${msgParts.join(' • ')}`) : ''
    };
}

const HQ_MIRRORABLE_STATUSES = new Set([
    'PENDING', 'NEW', 'PROCESSING', 'CONFIRMED', 'SHIPPING_CMD', 'PACKED', 'SHIPPED', 'CANCELLED', 'RETURNED'
]);
const STATUS_VN_LABELS = {
    PENDING: 'Chờ xử lý',
    NEW: 'Đơn mới',
    PROCESSING: 'Đang xử lý',
    CONFIRMED: 'Đã xác nhận',
    SHIPPING_CMD: 'Lệnh xuất',
    PACKED: 'Sẵn sàng',
    SHIPPED: 'Đã giao',
    COMPLETED: 'Hoàn tất',
    CANCELLED: 'Đã hủy',
    RETURNED: 'Trả hàng'
};

/**
 * ĐỒNG BỘ NGƯỢC 2 CHIỀU (Hội sở -> Chi nhánh):
 * Khi Hội sở chuyển trạng thái đơn hàng nội bộ `IC-<subCode>-<orderCode>`
 * (PENDING / PROCESSING / SHIPPING_CMD / PACKED / SHIPPED / CANCELLED / RETURNED)
 * hoặc cập nhật thông tin chành xe, tài xế, biển số, ảnh giao hàng, Serial:
 *  → Tự động đồng bộ trạng thái & thông tin giao vận sang đơn `<orderCode>` và PO `PO-HQ-<orderCode>` bên chi nhánh!
 *  → TRỪ trạng thái HOÀN TẤT ĐƠN HÀNG (`COMPLETED`): không tự chuyển đơn chi nhánh sang `COMPLETED`
 *    (và không hạ trạng thái nếu đơn chi nhánh đã tự chốt `COMPLETED`).
 */
async function syncHqOrderStatusBackToSubsidiary({ hqOrderId, actorUser, statusChanged = false }) {
    if (!hqOrderId) return { skipped: true, reason: 'NO_HQ_ORDER_ID' };
    const hqRes = await pool.hq.query(`SELECT * FROM orders WHERE id = $1 LIMIT 1`, [hqOrderId]);
    if (!hqRes.rows.length) return { skipped: true, reason: 'HQ_ORDER_NOT_FOUND' };
    const hqOrd = hqRes.rows[0];
    const hqCode = String(hqOrd.order_code || '').trim();

    // Nhận diện mã đơn nội bộ: IC-<SUBCODE>-<SUB_ORDER_CODE> (tách riêng đơn bổ sung -BS<n>)
    const isSupplementary = /-BS\d+$/i.test(hqCode);
    const m = hqCode.match(/^IC-([A-Z0-9_]+)-(.+?)(?:-BS\d+)?$/i);
    if (!m) return { skipped: true, reason: 'NOT_INTERCOMPANY_ORDER' };

    const subCode = String(m[1]).toUpperCase().trim();
    const subOrderCode = String(m[2]).trim();
    const companyContext = require('./companyContext.service');
    const subCompany = await companyContext.getCompanyByCode(subCode);
    if (!subCompany || !subCompany.db_name || subCompany.is_hq) {
        return { skipped: true, reason: 'SUBSIDIARY_NOT_FOUND' };
    }

    const subPool = pool.getPoolForDb(subCompany.db_name);
    if (!subPool) return { skipped: true, reason: 'SUB_POOL_UNAVAILABLE' };

    const hqStatus = String(hqOrd.status || '').toUpperCase().trim();
    const hqItemsRes = await pool.hq.query(`SELECT product_id, sku, serial_number FROM order_items WHERE order_id = $1`, [hqOrd.id]);

    const subClient = await subPool.connect();
    try {
        await subClient.query('BEGIN');
        const subOrdRes = await subClient.query(`SELECT * FROM orders WHERE order_code = $1 FOR UPDATE`, [subOrderCode]);
        if (!subOrdRes.rows.length) {
            await subClient.query('ROLLBACK');
            return { skipped: true, reason: 'SUB_ORDER_NOT_FOUND' };
        }
        const subOrd = subOrdRes.rows[0];
        const subStatus = String(subOrd.status || '').toUpperCase().trim();

        // Tính trạng thái mới cho đơn chi nhánh:
        // - TRỪ ĐOẠN HOÀN TẤT (COMPLETED): nếu HQ chuyển COMPLETED hoặc đơn chi nhánh đã COMPLETED -> KHÔNG đụng trạng thái chi nhánh!
        // - Đơn bổ sung (-BS) không ghi đè trạng thái đơn gốc chi nhánh.
        // - Mọi thay đổi trạng thái khác trên đơn HQ gốc (PENDING, PROCESSING, CONFIRMED, SHIPPING_CMD, PACKED, SHIPPED, CANCELLED, RETURNED)
        //   đều được đồng bộ trực tiếp về đơn chi nhánh!
        let nextSubStatus = subStatus;
        if (!isSupplementary && subStatus !== 'COMPLETED' && hqStatus !== 'COMPLETED') {
            if (statusChanged && HQ_MIRRORABLE_STATUSES.has(hqStatus)) {
                nextSubStatus = hqStatus;
            } else if (!statusChanged && subStatus !== 'CANCELLED' && subStatus !== 'RETURNED') {
                // Nếu HQ chỉ cập nhật ảnh/thông tin phụ mà không đổi trạng thái: chỉ tiến lên PACKED/SHIPPED nếu chi nhánh đang đứng sau
                if (hqStatus === 'PACKED' && ['PENDING', 'NEW', 'PROCESSING', 'CONFIRMED', 'SHIPPING_CMD'].includes(subStatus)) {
                    nextSubStatus = 'PACKED';
                } else if (hqStatus === 'SHIPPED' && ['PENDING', 'NEW', 'PROCESSING', 'CONFIRMED', 'SHIPPING_CMD', 'PACKED'].includes(subStatus)) {
                    nextSubStatus = 'SHIPPED';
                }
            }
        }

        const pickNonEmpty = (a, b) => (a && String(a).trim() !== '' ? a : (b || ''));
        const nextDeliveryCompany = pickNonEmpty(hqOrd.delivery_company, subOrd.delivery_company);
        const nextCarrierAddr = pickNonEmpty(hqOrd.carrier_address, subOrd.carrier_address);
        const nextDriver = pickNonEmpty(hqOrd.driver_name, subOrd.driver_name);
        const nextVehicle = pickNonEmpty(hqOrd.vehicle_plate, subOrd.vehicle_plate);
        const nextPlate = pickNonEmpty(hqOrd.license_plate, subOrd.license_plate);
        const nextShipNote = pickNonEmpty(hqOrd.shipping_note, subOrd.shipping_note);

        // Gộp ảnh chứng từ giao hàng từ Hội sở (chống trùng theo URL) để chi nhánh luôn thấy đủ ảnh kho HQ chụp
        let nextProofs = subOrd.delivery_proofs;
        try {
            const subArr = Array.isArray(subOrd.delivery_proofs)
                ? subOrd.delivery_proofs
                : (typeof subOrd.delivery_proofs === 'string' && subOrd.delivery_proofs.trim() ? JSON.parse(subOrd.delivery_proofs) : []);
            const hqArr = Array.isArray(hqOrd.delivery_proofs)
                ? hqOrd.delivery_proofs
                : (typeof hqOrd.delivery_proofs === 'string' && hqOrd.delivery_proofs.trim() ? JSON.parse(hqOrd.delivery_proofs) : []);
            if (hqArr.length > 0) {
                const seen = new Set(subArr.map(p => (typeof p === 'string' ? p : (p && p.url) || JSON.stringify(p))));
                const merged = [...subArr];
                let addedAny = false;
                for (const p of hqArr) {
                    const key = typeof p === 'string' ? p : ((p && p.url) || JSON.stringify(p));
                    if (!seen.has(key)) {
                        seen.add(key);
                        merged.push(p);
                        addedAny = true;
                    }
                }
                if (addedAny) nextProofs = JSON.stringify(merged);
            }
        } catch (_) {}

        const shouldStampDispatch = (nextSubStatus === 'SHIPPED' || nextSubStatus === 'COMPLETED');
        await subClient.query(
            `UPDATE orders
             SET status = $1,
                 dispatched_at = CASE WHEN $11::boolean THEN COALESCE(dispatched_at, $2::timestamp, NOW()::timestamp) ELSE dispatched_at END,
                 delivery_company = $3,
                 carrier_address = $4,
                 driver_name = $5,
                 vehicle_plate = $6,
                 license_plate = $7,
                 shipping_note = $8,
                 delivery_proofs = COALESCE($9, delivery_proofs)
             WHERE id = $10`,
            [
                nextSubStatus,
                hqOrd.dispatched_at || null,
                nextDeliveryCompany,
                nextCarrierAddr,
                nextDriver,
                nextVehicle,
                nextPlate,
                nextShipNote,
                typeof nextProofs === 'string' ? nextProofs : (nextProofs ? JSON.stringify(nextProofs) : null),
                subOrd.id,
                shouldStampDispatch
            ]
        );

        // Nếu đơn chi nhánh chuyển sang CANCELLED / RETURNED -> dọn hoa hồng chưa chi (không đụng tồn kho HQ vì HQ đã hoàn rồi)
        if (nextSubStatus !== subStatus && (nextSubStatus === 'CANCELLED' || nextSubStatus === 'RETURNED')) {
            await subClient.query(
                `DELETE FROM sales_commissions WHERE ref_type IN ('ORDER', 'ORDER_MANAGER') AND ref_id = $1 AND COALESCE(paid_status, '') != 'PAID'`,
                [String(subOrd.id)]
            ).catch(() => {});
        }

        // Đồng bộ Serial từ kho Hội sở về dòng hàng chi nhánh (nếu chi nhánh chưa nhập serial)
        for (const hi of (hqItemsRes.rows || [])) {
            const sn = String(hi.serial_number || '').trim();
            if (!sn) continue;
            if (hi.product_id) {
                await subClient.query(
                    `UPDATE order_items SET serial_number = $1
                     WHERE order_id = $2 AND product_id = $3 AND COALESCE(TRIM(serial_number), '') = ''`,
                    [sn, subOrd.id, hi.product_id]
                ).catch(() => {});
            } else if (hi.sku) {
                await subClient.query(
                    `UPDATE order_items SET serial_number = $1
                     WHERE order_id = $2 AND UPPER(COALESCE(sku, '')) = UPPER($3) AND COALESCE(TRIM(serial_number), '') = ''`,
                    [sn, subOrd.id, hi.sku]
                ).catch(() => {});
            }
        }

        // Đồng bộ trạng thái PO chi nhánh (KHÔNG bao giờ tự set 'Hoàn Tất Nhập Kho' để tránh đụng FIFO)
        if (!isSupplementary) {
            const poCode = `PO-HQ-${subOrderCode}`;
            if (hqStatus === 'SHIPPED') {
                await subClient.query(
                    `UPDATE purchases SET status = 'Đang Giao Hàng', updated_at = NOW()
                     WHERE po_code = $1 AND status IN ('Chờ Giao Hàng', 'Đã Hủy')`,
                    [poCode]
                ).catch(() => {});
            } else if (hqStatus === 'CANCELLED') {
                await subClient.query(
                    `UPDATE purchases SET status = 'Đã Hủy', updated_at = NOW()
                     WHERE po_code = $1 AND UPPER(TRIM(COALESCE(status, ''))) NOT IN ('HOÀN TẤT NHẬP KHO', 'ĐÃ NHẬP KHO', 'COMPLETED')`,
                    [poCode]
                ).catch(() => {});
            } else if (statusChanged && ['PENDING', 'NEW', 'PROCESSING', 'CONFIRMED', 'SHIPPING_CMD', 'PACKED'].includes(hqStatus)) {
                await subClient.query(
                    `UPDATE purchases SET status = 'Chờ Giao Hàng', updated_at = NOW()
                     WHERE po_code = $1 AND status IN ('Đang Giao Hàng', 'Đã Hủy')`,
                    [poCode]
                ).catch(() => {});
            }
        }

        if (subOrd.customer_id && nextSubStatus !== subStatus) {
            await customerDebt.syncCustomerBalance(subClient, subOrd.customer_id).catch(() => {});
        }

        await subClient.query('COMMIT');
        const oldLbl = STATUS_VN_LABELS[subStatus] || subStatus;
        const newLbl = STATUS_VN_LABELS[nextSubStatus] || nextSubStatus;
        return {
            skipped: false,
            sub_company_code: subCode,
            sub_order_code: subOrderCode,
            old_status: subStatus,
            new_status: nextSubStatus,
            status_synced: nextSubStatus !== subStatus,
            message: nextSubStatus !== subStatus
                ? `Đã đồng bộ trạng thái về chi nhánh ${subCode} (${subOrderCode}: ${oldLbl} → ${newLbl})`
                : ''
        };
    } catch (err) {
        await subClient.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        subClient.release();
    }
}

module.exports = {
    syncSubsidiaryOrderToHq,
    syncHqOrderStatusBackToSubsidiary,
    resolveIntercompanyBrandingForOrder,
    getSubsidiaryBranding,
    resolveSubsidiaryShipTo,
    syncShipToFieldsOnHqOrder,
    ensureDeliveryModeColumn,
    normalizeDeliveryMode,
    computeItemsDiff,
    DELIVERY_MODE_DIRECT,
    DELIVERY_MODE_BRANCH_WH,
    HQ_SUPPLIER_CODE,
    HQ_SUPPLIER_NAME
};
