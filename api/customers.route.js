const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { buildSqlUnaccentSearch } = require('../services/smartSearch.service');
const multer = require('multer');
const path = require('path');
const googleDriveService = require('../services/googleDrive.service');

const uploadDoc = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

function isAuthorizedAdmin(req) {
    // Bảo mật: Đọc role từ req.user đã được giải mã và xác thực qua JWT
    if (req.user && req.user.role) {
        const userRole = String(req.user.role).toUpperCase().trim();
        const adminRoles = ["ADMIN", "SUPER_ADMIN", "GIAM_DOC", "TONG_GIAM_DOC", "DIRECTOR"];
        return adminRoles.includes(userRole);
    }
    return false;
}

let _crmRolePermsCache = null;
let _crmRolePermsCacheAt = 0;

async function getRolePermissionsFromDB() {
    const now = Date.now();
    if (_crmRolePermsCache && now - _crmRolePermsCacheAt < 60000) {
        return _crmRolePermsCache;
    }
    try {
        const { rows } = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'role_permissions'");
        if (rows.length > 0) {
            _crmRolePermsCache = typeof rows[0].setting_value === 'string' ? JSON.parse(rows[0].setting_value) : rows[0].setting_value;
            _crmRolePermsCacheAt = now;
            return _crmRolePermsCache;
        }
    } catch (e) {}
    return null;
}

/**
 * Kiểm tra xem tài khoản nhân viên có quyền CHỈNH SỬA CRM (sale-crm) hay không
 * Hỗ trợ cả Role Admin, Phân quyền vai trò (role_permissions) và Phân quyền riêng (custom_modules)
 */
async function canUserEditCRM(req) {
    if (isAuthorizedAdmin(req)) return true;
    if (!req.user) return false;

    // 1. Kiểm tra quyền gán riêng cho từng nhân viên (custom_modules)
    let customMods = req.user.custom_modules;
    if (!customMods && req.user.id && pool && typeof pool.query === 'function') {
        try {
            const uRes = await pool.query("SELECT custom_modules FROM users WHERE id = $1", [req.user.id]);
            if (uRes.rows.length > 0) {
                const raw = uRes.rows[0].custom_modules;
                customMods = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
            }
        } catch (e) {
            customMods = [];
        }
    }
    if (Array.isArray(customMods)) {
        if (customMods.includes('sale-crm:NONE') || customMods.includes('crm:NONE')) return false;
        if (customMods.some(m => ['sale-crm:EDIT', 'sale-crm', 'crm:EDIT', 'crm', 'admin-crm:EDIT', 'admin-crm'].includes(m))) return true;
        if (customMods.includes('sale-crm:VIEW') || customMods.includes('crm:VIEW')) return false;
    }

    // 2. Kiểm tra theo Vai trò (role_permissions trong CSDL)
    const userRole = String(req.user.role || '').toUpperCase().trim();
    const rolePerms = await getRolePermissionsFromDB();
    if (rolePerms) {
        const perms = rolePerms[userRole] || rolePerms[req.user.role];
        if (perms) {
            if (Array.isArray(perms)) {
                if (perms.includes('*') || perms.includes('sale-crm:EDIT') || perms.includes('sale-crm')) return true;
                if (perms.includes('sale-crm:NONE') || perms.includes('sale-crm:VIEW')) return false;
            } else if (typeof perms === 'object') {
                if (perms['*'] === 'EDIT' || perms['sale-crm'] === 'EDIT') return true;
                if (perms['sale-crm'] === 'NONE' || perms['sale-crm'] === 'VIEW') return false;
            }
        }
    }

    // 3. Fallback cho các vai trò kinh doanh mặc định
    return ['SALE_ADMIN', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD'].includes(userRole);
}

/**
 * Đồng bộ công nợ & doanh số khách hàng chuẩn xác theo Sổ Nợ (Khấu trừ cả debt_transactions)
 */
async function syncCustomerBalance(clientOrPool, customerId) {
    if (!customerId) return;
    try {
        await clientOrPool.query(`
            UPDATE customers 
            SET 
                current_debt = GREATEST(0, agg.debt),
                payable_debt = GREATEST(0, -agg.debt),
                total_sales = agg.sales
            FROM (
                SELECT 
                    ROUND(
                        COALESCE((
                            SELECT SUM(total_amount) 
                            FROM orders 
                            WHERE customer_id = $1 
                              AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                              AND status NOT IN ('CANCELLED', 'RETURNED')
                        ), 0)
                        + COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'PAY'), 0)
                        - GREATEST(
                            COALESCE((SELECT SUM(amount) FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'RECEIVE'), 0),
                            COALESCE((
                                SELECT SUM(paid_amount) 
                                FROM orders 
                                WHERE customer_id = $1 
                                  AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                                  AND status NOT IN ('CANCELLED', 'RETURNED')
                            ), 0)
                        )
                    ) as debt,
                    COALESCE((
                        SELECT SUM(total_amount) 
                        FROM orders 
                        WHERE customer_id = $1 
                          AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                          AND status NOT IN ('CANCELLED', 'RETURNED')
                    ), 0) as sales
            ) agg
            WHERE id = $1
        `, [customerId]);
    } catch(err) {
        console.warn('Lỗi syncCustomerBalance trong customers.route:', err.message);
    }
}


// Tự động khởi tạo & đồng bộ cấu trúc bảng customers & customer_logs
(async () => {
    try {
        await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_code ON customers (customer_code);
            CREATE TABLE IF NOT EXISTS customer_logs (
                id SERIAL PRIMARY KEY,
                customer_id INT,
                note TEXT,
                status VARCHAR(50) DEFAULT 'NOTE',
                handler VARCHAR(255),
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            );
            ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'NOTE';
            ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS handler VARCHAR(255);
            ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();

            CREATE TABLE IF NOT EXISTS customer_documents (
                id SERIAL PRIMARY KEY,
                customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
                doc_type VARCHAR(50) NOT NULL,
                title VARCHAR(255) NOT NULL,
                doc_number VARCHAR(100),
                doc_date DATE DEFAULT CURRENT_DATE,
                ref_code VARCHAR(100),
                file_url TEXT NOT NULL,
                file_name VARCHAR(255),
                file_size BIGINT,
                mime_type VARCHAR(100),
                notes TEXT,
                uploaded_by VARCHAR(100),
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_customer_docs_cust_id ON customer_documents(customer_id);
            CREATE INDEX IF NOT EXISTS idx_customer_docs_doc_type ON customer_documents(doc_type);
        `);
    } catch (e) {
        console.warn("Init customers & customer_documents schema warning:", e.message);
    }
})();

// Endpoint BATCH / BULK IMPORT SIÊU TỐC CHO EXCEL & QUICK UPLOAD KHÁCH HÀNG
router.post('/bulk', async (req, res) => {
    const client = await pool.connect();
    try {
        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, error: 'Danh sách khách hàng trống!' });
        }

        await client.query('BEGIN');

        let insertedCount = 0;
        let updatedCount = 0;

        for (let idx = 0; idx < items.length; idx++) {
            const item = items[idx];
            const rawName = item.name || item.full_name || '';
            const finalName = String(rawName).trim();
            const rawPhone = item.phone ? String(item.phone).trim() : '';
            const rawCode = item.customer_code ? String(item.customer_code).trim().toUpperCase() : '';
            const nickname = item.nickname ? String(item.nickname).trim() : '';
            const address = item.address ? String(item.address).trim() : '';
            const vatCompany = item.vat_company ? String(item.vat_company).trim() : '';
            const vatTaxcode = item.vat_taxcode ? String(item.vat_taxcode).trim() : '';
            const vatAddress = item.vat_address ? String(item.vat_address).trim() : '';
            const vatEmail = item.vat_email ? String(item.vat_email).trim() : '';
            
            let tier = parseInt(item.tier || item.vip_level || item.customer_tier) || 1;
            if (tier < 1 || tier > 6) tier = 1;
            
            const debtLimit = Math.max(0, parseFloat(item.debt_limit) || 0);
            const rewardPoints = Math.max(0, parseFloat(item.reward_points) || 0);

            // Nếu không có tên và không có SĐT và không có Mã KH thì bỏ qua
            if (!finalName && !rawPhone && !rawCode) continue;

            const customerName = finalName || (rawPhone ? 'Khách ' + rawPhone : 'Khách Mới');

            // Tìm xem khách hàng đã tồn tại trong CSDL chưa
            // 1. Khớp theo customer_code (nếu có)
            // 2. Khớp theo SĐT (nếu có SĐT)
            // 3. Khớp theo Mã số thuế (nếu có MST và không có SĐT)
            let existing = null;
            if (rawCode) {
                const findByCode = await client.query('SELECT id, customer_code FROM customers WHERE UPPER(customer_code) = $1 LIMIT 1', [rawCode]);
                if (findByCode.rows.length > 0) {
                    existing = findByCode.rows[0];
                }
            }
            if (!existing && rawPhone) {
                const findByPhone = await client.query('SELECT id, customer_code FROM customers WHERE phone = $1 OR phone = $2 LIMIT 1', [rawPhone, rawPhone.replace(/\s+/g, '')]);
                if (findByPhone.rows.length > 0) {
                    existing = findByPhone.rows[0];
                }
            }
            if (!existing && vatTaxcode && vatTaxcode.length >= 8) {
                const findByTax = await client.query('SELECT id, customer_code FROM customers WHERE vat_taxcode = $1 LIMIT 1', [vatTaxcode]);
                if (findByTax.rows.length > 0) {
                    existing = findByTax.rows[0];
                }
            }

            if (existing) {
                // UPDATE khách hàng hiện có
                await client.query(`
                    UPDATE customers SET 
                        name = COALESCE(NULLIF($1, ''), name),
                        full_name = COALESCE(NULLIF($1, ''), full_name, name),
                        phone = CASE WHEN $2 <> '' THEN $2 ELSE phone END,
                        nickname = CASE WHEN $3 <> '' THEN $3 ELSE nickname END,
                        address = CASE WHEN $4 <> '' THEN $4 ELSE address END,
                        vat_company = CASE WHEN $5 <> '' THEN $5 ELSE vat_company END,
                        vat_taxcode = CASE WHEN $6 <> '' THEN $6 ELSE vat_taxcode END,
                        vat_address = CASE WHEN $7 <> '' THEN $7 ELSE vat_address END,
                        vat_email = CASE WHEN $8 <> '' THEN $8 ELSE vat_email END,
                        tier = CASE WHEN $9 > 0 THEN $9 ELSE tier END,
                        vip_level = CASE WHEN $9 > 0 THEN $9 ELSE vip_level END,
                        debt_limit = CASE WHEN $10 > 0 THEN $10 ELSE debt_limit END,
                        reward_points = CASE WHEN $11 > 0 THEN $11 ELSE reward_points END
                    WHERE id = $12
                `, [
                    customerName, rawPhone, nickname, address, 
                    vatCompany, vatTaxcode, vatAddress, vatEmail, 
                    tier, debtLimit, rewardPoints, existing.id
                ]);
                updatedCount++;
            } else {
                // INSERT khách hàng mới
                const finalCode = rawCode || ('KH' + Date.now().toString(36).toUpperCase() + (idx + 1).toString().padStart(2, '0'));
                await client.query(`
                    INSERT INTO customers (
                        customer_code, name, full_name, phone, nickname, address,
                        vat_company, vat_taxcode, vat_address, vat_email,
                        tier, vip_level, debt_limit, reward_points
                    ) VALUES (
                        $1, $2, $2, $3, $4, $5,
                        $6, $7, $8, $9,
                        $10, $10, $11, $12
                    )
                `, [
                    finalCode, customerName, rawPhone, nickname, address,
                    vatCompany, vatTaxcode, vatAddress, vatEmail,
                    tier, debtLimit, rewardPoints
                ]);
                insertedCount++;
            }
        }

        await client.query('COMMIT');
        res.json({
            success: true,
            total: insertedCount + updatedCount,
            inserted: insertedCount,
            updated: updatedCount,
            message: `Đã xử lý thành công ${insertedCount + updatedCount} khách hàng (Thêm mới: ${insertedCount}, Cập nhật: ${updatedCount})!`
        });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// TÌM KIẾM KHÁCH HÀNG (DÙNG CHO POS / AUTOCOMPLETE)
router.get('/search', async (req, res) => {
    try {
        const q = (req.query.q || '').trim();
        if (!q) return res.json([]);
        const searchObj = buildSqlUnaccentSearch(
            ['name', 'full_name', 'phone', 'nickname', 'customer_code', 'vat_taxcode', 'vat_company', 'address'],
            q,
            1
        );
        const { rows } = await pool.query(`
            SELECT id, 
                   COALESCE(NULLIF(name, ''), full_name, 'Khách Lẻ') as name, 
                   COALESCE(NULLIF(full_name, ''), name, 'Khách Lẻ') as full_name, 
                   phone, address, customer_code, nickname, 
                   vat_company, vat_taxcode, vat_address, vat_email, 
                   reward_points, 
                   COALESCE(customers.current_debt, 0) as current_debt,
                   COALESCE(customers.payable_debt, 0) as payable_debt,
                   COALESCE(customers.total_sales, customers.total_spent, 0) as total_sales,
                   COALESCE(debt_limit, 0) as debt_limit,
                   COALESCE(tier, vip_level, 1) as customer_tier,
                   COALESCE(tier, vip_level, 1) as vip_level,
                   COALESCE(tier, vip_level, 1) as tier,
                   COALESCE(shipping_addresses, '[]'::jsonb) as shipping_addresses
            FROM customers 
            WHERE ${searchObj.clause}
            ORDER BY id DESC
            LIMIT 20
        `, searchObj.params);
        res.json(rows);
    } catch (e) {
        res.json([]);
    }
});

// LẤY DANH SÁCH KHÁCH HÀNG (KÈM CHỈ SỐ QUÀ TẶNG & TRI ÂN & HẠN MỨC NỢ)
router.get('/', async (req, res) => {
    try {
        const isCompact = req.query.compact === '1' || req.query.pos === '1';
        if (isCompact) {
            const { rows } = await pool.query(`
                SELECT id, customer_code, 
                       COALESCE(NULLIF(name, ''), full_name, 'Khách Lẻ') as name, 
                       COALESCE(NULLIF(full_name, ''), name, 'Khách Lẻ') as full_name, 
                       phone, address, nickname,
                       COALESCE(current_debt, 0) as current_debt,
                       COALESCE(debt_limit, 0) as debt_limit,
                       COALESCE(tier, vip_level, 1) as customer_tier,
                       COALESCE(tier, vip_level, 1) as tier,
                       COALESCE(tier, vip_level, 1) as vip_level,
                       COALESCE(shipping_addresses, '[]'::jsonb) as shipping_addresses
                FROM customers
                ORDER BY id DESC
            `);
            return res.json({ success: true, data: rows });
        }

        const { rows } = await pool.query(`
            SELECT c.id, 
                   COALESCE(NULLIF(c.name, ''), c.full_name, 'Khách Lẻ') as name, 
                   COALESCE(NULLIF(c.full_name, ''), c.name, 'Khách Lẻ') as full_name, 
                   c.phone, c.address, c.customer_code, c.nickname, 
                   c.vat_company, c.vat_taxcode, c.vat_address, c.vat_email, 
                   c.reward_points, 
                   COALESCE(c.current_debt, 0) as current_debt,
                   COALESCE(c.payable_debt, 0) as payable_debt,
                   COALESCE(c.total_sales, c.total_spent, 0) as total_sales,
                   COALESCE(c.debt_limit, 0) as debt_limit,
                   COALESCE(c.tier, c.vip_level, 1) as customer_tier,
                   COALESCE(c.tier, c.vip_level, 1) as vip_level,
                   COALESCE(c.tier, c.vip_level, 1) as tier,
                   COALESCE(c.shipping_addresses, '[]'::jsonb) as shipping_addresses,
                   COALESCE(g.total_gifts_count, 0)::int as total_gifts_count,
                   COALESCE(g.total_gifts_value, 0)::numeric as total_gifts_value,
                   g.last_gift_date,
                   g.last_gift_name,
                   g.last_gift_occasion
            FROM customers c
            LEFT JOIN (
                SELECT customer_id,
                       COUNT(id) as total_gifts_count,
                       SUM(COALESCE(gift_value, 0)) as total_gifts_value,
                       MAX(gift_date) as last_gift_date,
                       (ARRAY_AGG(gift_name ORDER BY gift_date DESC, id DESC))[1] as last_gift_name,
                       (ARRAY_AGG(COALESCE(occasion, 'Tri ân') ORDER BY gift_date DESC, id DESC))[1] as last_gift_occasion
                FROM customer_gifts
                GROUP BY customer_id
            ) g ON c.id = g.customer_id
            ORDER BY c.id DESC
        `);
        res.json({ success: true, data: rows });
    } catch (e) {
        res.json({ success: false, error: e.message, data: [] });
    }
});

// TẠO MỚI TỪ CRM (TẠO MỚI 100%, KHÔNG CÒN TÍNH NĂNG GHI ĐÈ)
router.post('/', async (req, res) => {
    try {
        const { name, full_name, phone, address, nickname, vat_company, vat_taxcode, vat_address, vat_email, debt_limit } = req.body;
        const finalName = name || full_name || 'Khách Mới';
        const finalPhone = phone || '';
        const code = 'KH' + Date.now() + Math.floor(Math.random() * 1000);
        const finalDebtLimit = parseFloat(debt_limit) || 0;
        
        const insert = await pool.query(`
            INSERT INTO customers (customer_code, name, full_name, phone, address, nickname, vat_company, vat_taxcode, vat_address, vat_email, tier, vip_level, debt_limit)
            VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, 1, 1, $10) RETURNING id
        `, [code, finalName, finalPhone, address||'', nickname||'', vat_company||'', vat_taxcode||'', vat_address||'', vat_email||'', finalDebtLimit]);
        
        const newId = insert.rows[0].id;
        const customerData = {
            id: newId,
            customer_code: code,
            name: finalName,
            full_name: finalName,
            phone: finalPhone,
            address: address || '',
            nickname: nickname || '',
            vat_company: vat_company || '',
            vat_taxcode: vat_taxcode || '',
            vat_address: vat_address || '',
            vat_email: vat_email || '',
            vip_level: 1,
            tier: 1,
            customer_tier: 1,
            reward_points: 0,
            current_debt: 0,
            debt_limit: finalDebtLimit,
            total_sales: 0,
            total_gifts_count: 0,
            total_gifts_value: 0,
            last_gift_date: null,
            last_gift_name: null,
            last_gift_occasion: null
        };
        
        res.json({ success: true, id: newId, data: customerData });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// CẬP NHẬT HỒ SƠ & VAT
router.put('/:id/profile', async (req, res) => {
    try {
        const { id } = req.params;
        const { name, phone, nickname, address, vat_company, vat_taxcode, vat_address, vat_email } = req.body;
        await pool.query(`
            UPDATE customers SET 
                name = $1, full_name = $1, phone = $2, nickname = $3, address = $4,
                vat_company = $5, vat_taxcode = $6, vat_address = $7, vat_email = $8
            WHERE id = $9
        `, [name, phone, nickname, address, vat_company, vat_taxcode, vat_address, vat_email, id]);
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// QUẢN LÝ ĐỊA CHỈ GIAO HÀNG (CRM SHIPPING PROFILES)
router.get('/:id/shipping-addresses', async (req, res) => {
    try {
        const { id } = req.params;
        const { rows } = await pool.query(
            "SELECT id, COALESCE(shipping_addresses, '[]'::jsonb) as shipping_addresses FROM customers WHERE id = $1",
            [id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng!' });
        }
        res.json({ success: true, data: rows[0].shipping_addresses || [] });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/:id/shipping-addresses', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            id: addressId,
            label,
            delivery_company,
            carrier_address,
            recipient_name,
            recipient_phone,
            address,
            shipping_note
        } = req.body;

        const { rows } = await pool.query(
            "SELECT id, name, COALESCE(shipping_addresses, '[]'::jsonb) as shipping_addresses FROM customers WHERE id = $1",
            [id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng!' });
        }

        let list = rows[0].shipping_addresses;
        if (!Array.isArray(list)) list = [];

        let savedProfile = null;
        const nowIso = new Date().toISOString();

        if (addressId) {
            // CẬP NHẬT ĐỊA CHỈ ĐÃ CÓ
            const idx = list.findIndex(item => item && item.id === addressId);
            if (idx >= 0) {
                const existing = list[idx];
                const finalLabel = label && label.trim() ? label.trim() : (existing.label || delivery_company || address || 'Địa chỉ giao hàng');
                list[idx] = {
                    ...existing,
                    label: finalLabel,
                    delivery_company: delivery_company !== undefined ? String(delivery_company).trim() : existing.delivery_company,
                    carrier_address: carrier_address !== undefined ? String(carrier_address).trim() : existing.carrier_address,
                    recipient_name: recipient_name !== undefined ? String(recipient_name).trim() : existing.recipient_name,
                    recipient_phone: recipient_phone !== undefined ? String(recipient_phone).trim() : existing.recipient_phone,
                    address: address !== undefined ? String(address).trim() : existing.address,
                    shipping_note: shipping_note !== undefined ? String(shipping_note).trim() : existing.shipping_note,
                    updated_at: nowIso
                };
                savedProfile = list[idx];
            }
        }

        if (!savedProfile) {
            // TẠO MỚI ĐỊA CHỈ
            if (list.length >= 10) {
                return res.status(400).json({
                    success: false,
                    error: 'Khách hàng này đã lưu tối đa 10 địa chỉ giao hàng. Vui lòng cập nhật hoặc xóa bớt địa chỉ cũ trước khi thêm mới!'
                });
            }

            const cleanDelivery = delivery_company ? String(delivery_company).trim() : '';
            const cleanAddress = address ? String(address).trim() : '';
            const newId = 'addr_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
            const defaultLabel = cleanDelivery ? cleanDelivery : (cleanAddress ? cleanAddress.substring(0, 30) : ('Địa chỉ ' + (list.length + 1)));
            const finalLabel = label && label.trim() ? label.trim() : defaultLabel;

            savedProfile = {
                id: newId,
                label: finalLabel,
                delivery_company: cleanDelivery,
                carrier_address: carrier_address ? String(carrier_address).trim() : '',
                recipient_name: recipient_name ? String(recipient_name).trim() : '',
                recipient_phone: recipient_phone ? String(recipient_phone).trim() : '',
                address: cleanAddress,
                shipping_note: shipping_note ? String(shipping_note).trim() : '',
                created_at: nowIso,
                updated_at: nowIso
            };
            list.push(savedProfile);
        }

        await pool.query(
            "UPDATE customers SET shipping_addresses = $1::jsonb WHERE id = $2",
            [JSON.stringify(list), id]
        );

        res.json({
            success: true,
            message: addressId ? 'Đã cập nhật lại địa chỉ giao hàng trong CRM!' : 'Đã lưu địa chỉ giao hàng mới vào CRM thành công!',
            data: list,
            profile: savedProfile
        });
    } catch (e) {
        console.error('Error saving shipping address:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/:id/shipping-addresses/:addressId', async (req, res) => {
    try {
        const { id, addressId } = req.params;
        const { rows } = await pool.query(
            "SELECT id, COALESCE(shipping_addresses, '[]'::jsonb) as shipping_addresses FROM customers WHERE id = $1",
            [id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng!' });
        }

        let list = rows[0].shipping_addresses;
        if (!Array.isArray(list)) list = [];
        const filtered = list.filter(item => item && item.id !== addressId);

        await pool.query(
            "UPDATE customers SET shipping_addresses = $1::jsonb WHERE id = $2",
            [JSON.stringify(filtered), id]
        );

        res.json({
            success: true,
            message: 'Đã xóa địa chỉ giao hàng khỏi CRM!',
            data: filtered
        });
    } catch (e) {
        console.error('Error deleting shipping address:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/:id/shipping-addresses', async (req, res) => {
    try {
        const { id } = req.params;
        const { addresses } = req.body;
        if (!Array.isArray(addresses)) {
            return res.status(400).json({ success: false, error: 'Dữ liệu addresses phải là danh sách (mảng)!' });
        }

        await pool.query(
            "UPDATE customers SET shipping_addresses = $1::jsonb WHERE id = $2",
            [JSON.stringify(addresses), id]
        );

        res.json({
            success: true,
            message: 'Đã cập nhật danh sách địa chỉ giao hàng trong CRM!',
            data: addresses
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// ĐỒNG BỘ ĐỊA CHỈ GIAO HÀNG TỪ CÁC ĐƠN HÀNG ĐÃ TẠO VÀO CRM
router.post('/sync-shipping-from-orders', async (req, res) => {
    try {
        const targetCustomerId = req.body.customer_id ? parseInt(req.body.customer_id, 10) : null;

        let query = `
            SELECT id, order_code, customer_id, delivery_company, carrier_address, 
                   recipient_name, recipient_phone, license_plate, shipping_note, created_at
            FROM orders
            WHERE customer_id IS NOT NULL
        `;
        const params = [];
        if (targetCustomerId) {
            query += ' AND customer_id = $1';
            params.push(targetCustomerId);
        }
        query += ' ORDER BY customer_id ASC, id DESC';

        const { rows: orderRows } = await pool.query(query, params);

        const customerOrdersMap = new Map();
        for (const o of orderRows) {
            const cid = o.customer_id;
            if (!customerOrdersMap.has(cid)) customerOrdersMap.set(cid, []);
            customerOrdersMap.get(cid).push(o);
        }

        const custIds = Array.from(customerOrdersMap.keys());
        if (custIds.length === 0) {
            return res.json({
                success: true,
                message: 'Không có đơn hàng nào cần đồng bộ.',
                updated_customers_count: 0,
                extracted_addresses_count: 0
            });
        }

        const { rows: custRows } = await pool.query(
            "SELECT id, COALESCE(shipping_addresses, '[]'::jsonb) as shipping_addresses FROM customers WHERE id = ANY($1::int[])",
            [custIds]
        );
        const existingCustMap = new Map(custRows.map(c => [c.id, Array.isArray(c.shipping_addresses) ? c.shipping_addresses : []]));

        function normalizeStr(str) {
            if (!str) return '';
            return str.trim().toLowerCase().replace(/\s+/g, ' ');
        }
        function cleanPhone(phone) {
            if (!phone) return '';
            return phone.replace(/\D/g, '');
        }
        function isPickupAtStore(addr) {
            if (!addr) return false;
            const s = normalizeStr(addr);
            const pickupKeywords = [
                'ghé kho lấy', 'khách ghé kho', 'lấy tại kho', 'tại kho', 'lấy tại shop', 
                'khách qua kho', 'tự lấy', 'khách tự lấy', 'qua kho lấy', 'qua lấy'
            ];
            return pickupKeywords.some(kw => s.includes(kw));
        }
        function areSimilarProfiles(p1, p2) {
            const a1 = normalizeStr(p1.address);
            const a2 = normalizeStr(p2.address);
            const c1 = normalizeStr(p1.delivery_company);
            const c2 = normalizeStr(p2.delivery_company);
            const ph1 = cleanPhone(p1.recipient_phone);
            const ph2 = cleanPhone(p2.recipient_phone);

            if (a1 && a2 && a1 === a2) {
                if (!c1 && !c2) return true;
                if (c1 && c2 && (c1.includes(c2) || c2.includes(c1))) return true;
                if (ph1 && ph2 && ph1 === ph2) return true;
            }
            if (c1 && c2 && (c1 === c2 || c1.includes(c2) || c2.includes(c1))) {
                if (ph1 && ph2 && ph1 === ph2) return true;
                if (a1 && a2 && (a1.includes(a2) || a2.includes(a1))) return true;
            }
            return false;
        }

        let updatedCustomersCount = 0;
        let totalAddressesCount = 0;

        for (const [cid, orders] of customerOrdersMap.entries()) {
            const existingList = existingCustMap.get(cid) || [];
            const mergedList = [...existingList];

            for (const o of orders) {
                const deliveryCompany = (o.delivery_company || '').trim();
                const carrierAddress = (o.carrier_address || '').trim();
                const recipientName = (o.recipient_name || '').trim();
                const recipientPhone = (o.recipient_phone || '').trim();
                const address = (o.license_plate || '').trim();
                const shippingNote = (o.shipping_note || '').trim();

                const hasCarrier = !!deliveryCompany;
                const hasAddress = !!address && !isPickupAtStore(address);
                const hasCarrierAddr = !!carrierAddress;

                if (!hasCarrier && !hasAddress && !hasCarrierAddr) continue;

                const newCandidate = {
                    delivery_company: deliveryCompany,
                    carrier_address: carrierAddress,
                    recipient_name: recipientName,
                    recipient_phone: recipientPhone,
                    address: address,
                    shipping_note: shippingNote,
                    created_at: o.created_at || new Date().toISOString()
                };

                let existingMatch = null;
                for (const p of mergedList) {
                    if (areSimilarProfiles(p, newCandidate)) {
                        existingMatch = p;
                        break;
                    }
                }

                if (existingMatch) {
                    if (!existingMatch.carrier_address && carrierAddress) existingMatch.carrier_address = carrierAddress;
                    if (!existingMatch.recipient_name && recipientName) existingMatch.recipient_name = recipientName;
                    if (!existingMatch.recipient_phone && recipientPhone) existingMatch.recipient_phone = recipientPhone;
                    if (!existingMatch.delivery_company && deliveryCompany) existingMatch.delivery_company = deliveryCompany;
                    if (!existingMatch.address && address) existingMatch.address = address;
                    continue;
                }

                let label = '';
                if (deliveryCompany) {
                    label = deliveryCompany;
                } else if (address) {
                    label = address.length > 25 ? address.substring(0, 25) + '...' : address;
                } else {
                    label = 'Địa chỉ ' + (mergedList.length + 1);
                }

                mergedList.push({
                    id: 'addr_sync_' + cid + '_' + mergedList.length + '_' + Math.random().toString(36).substring(2, 6),
                    label: label,
                    ...newCandidate,
                    updated_at: new Date().toISOString()
                });

                if (mergedList.length >= 5) break;
            }

            if (mergedList.length > existingList.length) {
                await pool.query(
                    "UPDATE customers SET shipping_addresses = $1::jsonb WHERE id = $2",
                    [JSON.stringify(mergedList), cid]
                );
                updatedCustomersCount++;
                totalAddressesCount += (mergedList.length - existingList.length);
            }
        }

        res.json({
            success: true,
            message: `Đã đồng bộ thành công ${totalAddressesCount} địa chỉ giao hàng cho ${updatedCustomersCount} khách hàng từ các đơn hàng!`,
            updated_customers_count: updatedCustomersCount,
            extracted_addresses_count: totalAddressesCount
        });
    } catch (e) {
        console.error('Error syncing shipping addresses from orders:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// CẬP NHẬT HẠNG & HẠN MỨC CÔNG NỢ & ĐIỂM (CÔNG NỢ TỒN ĐỌNG TỰ ĐỘNG ĐỒNG BỘ TỪ ĐƠN HÀNG, KHÔNG SỬA TAY)
router.put('/:id/tier', async (req, res) => {
    try {
        if (!isAuthorizedAdmin(req) && !(await canUserEditCRM(req))) {
            return res.status(403).json({ success: false, error: "⛔ TỪ CHỐI TRUY CẬP: Tài khoản của bạn chưa được cấp quyền điều chỉnh phân hạng và hạn mức tín dụng khách hàng!" });
        }
        const { id } = req.params;
        const { tier, points, debt_limit } = req.body;
        const tierVal = parseInt(tier) || 1;
        const debtLimitVal = Math.max(0, parseFloat(debt_limit) || 0);

        await pool.query(`
            UPDATE customers SET 
                tier = $1, 
                vip_level = $1, 
                reward_points = $2,
                debt_limit = $3
            WHERE id = $4
        `, [tierVal, parseFloat(points) || 0, debtLimitVal, id]);
        
        // Đồng bộ lại công nợ & doanh số chuẩn xác 100% theo Sổ Nợ
        await syncCustomerBalance(pool, id);

        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// XÓA HÀNG LOẠT KHÁCH HÀNG (CHỈ ÁP DỤNG CHO HẠNG 1 & KHÔNG CÓ SĐT & KHÔNG CÓ VAT)
router.post('/bulk-delete', async (req, res) => {
    try {
        if (!isAuthorizedAdmin(req)) {
            return res.status(403).json({ success: false, error: "⛔ TỪ CHỐI TRUY CẬP: Chỉ tài khoản Quản trị viên (Admin) mới có quyền thực hiện xóa khách hàng!" });
        }
        const { ids } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Chưa chọn khách hàng nào để xóa!' });
        }

        const numericIds = ids.map(x => Number(x)).filter(x => !isNaN(x) && x > 0);
        if (numericIds.length === 0) {
            return res.status(400).json({ success: false, error: 'Danh sách ID không hợp lệ!' });
        }

        // Lấy thông tin các khách hàng được chọn để kiểm tra điều kiện an toàn
        const { rows } = await pool.query(`
            SELECT id, name, phone, COALESCE(tier, vip_level, 1) as tier, vat_company, vat_taxcode,
                   (SELECT COUNT(id) FROM orders WHERE customer_id = customers.id) as orders_count
            FROM customers
            WHERE id = ANY($1::int[])
        `, [numericIds]);

        const deletable = [];
        const protectedList = [];

        for (const c of rows) {
            const hasPhone = c.phone && c.phone.trim() !== '' && c.phone.trim() !== '---';
            const hasVat = (c.vat_company && c.vat_company.trim() !== '') || (c.vat_taxcode && c.vat_taxcode.trim() !== '');
            const isTier1 = Number(c.tier) === 1;
            const hasOrders = Number(c.orders_count) > 0;

            // ĐIỀU KIỆN: Hạng 1 VÀ Không có SĐT VÀ Không có VAT VÀ Chưa có đơn hàng
            if (isTier1 && !hasPhone && !hasVat && !hasOrders) {
                deletable.push(c.id);
            } else {
                let reason = [];
                if (!isTier1) reason.push(`Hạng ${c.tier}`);
                if (hasPhone) reason.push(`SĐT: ${c.phone}`);
                if (hasVat) reason.push(`Có VAT`);
                if (hasOrders) reason.push(`Đã có đơn hàng`);
                protectedList.push({ id: c.id, name: c.name, reason: reason.join(', ') });
            }
        }

        if (deletable.length === 0) {
            return res.status(400).json({
                success: false,
                error: `Không có khách hàng nào đủ điều kiện xóa! Toàn bộ ${protectedList.length} khách được chọn đều được bảo vệ (do có SĐT, có VAT, có đơn hàng hoặc thuộc Hạng 2-6).`,
                protected_count: protectedList.length,
                protected_items: protectedList
            });
        }

        // Thực hiện xóa các khách hàng rác hợp lệ
        await pool.query('DELETE FROM customer_logs WHERE customer_id = ANY($1::int[])', [deletable]);
        await pool.query('DELETE FROM customer_gifts WHERE customer_id = ANY($1::int[])', [deletable]);
        await pool.query('DELETE FROM customers WHERE id = ANY($1::int[])', [deletable]);

        res.json({
            success: true,
            deleted_count: deletable.length,
            protected_count: protectedList.length,
            message: `🗑️ Đã xóa thành công ${deletable.length} khách hàng rác (Hạng 1, không SĐT, không VAT). Đã bảo vệ ${protectedList.length} khách hàng có dữ liệu quan trọng!`,
            protected_items: protectedList
        });

    } catch (e) {
        console.error("BULK DELETE ERROR:", e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// NÂNG HẠNG HÀNG LOẠT (BULK TIER UPGRADE)
router.post('/bulk-tier', async (req, res) => {
    try {
        if (!isAuthorizedAdmin(req) && !(await canUserEditCRM(req))) {
            return res.status(403).json({ success: false, error: "⛔ TỪ CHỐI TRUY CẬP: Tài khoản của bạn chưa được cấp quyền cập nhật phân hạng khách hàng hàng loạt!" });
        }
        const { ids, tier } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Chưa chọn khách hàng nào!' });
        }
        const tierVal = parseInt(tier);
        if (isNaN(tierVal) || tierVal < 1 || tierVal > 6) {
            return res.status(400).json({ success: false, error: 'Phân hạng không hợp lệ (1-6)!' });
        }

        const numericIds = ids.map(x => Number(x)).filter(x => !isNaN(x) && x > 0);
        await pool.query(`
            UPDATE customers 
            SET tier = $1, vip_level = $1 
            WHERE id = ANY($2::int[])
        `, [tierVal, numericIds]);

        const tierNames = {
            1: "Khách Lẻ",
            2: "Chốt Sale",
            3: "Đại Lý",
            4: "Sỉ C1",
            5: "Sỉ VIP",
            6: "NPP (Nhà Phân Phối)"
        };

        res.json({
            success: true,
            updated_count: numericIds.length,
            tier: tierVal,
            tier_name: tierNames[tierVal],
            message: `⭐ Đã chuyển thành công ${numericIds.length} khách hàng sang "Hạng ${tierVal}: ${tierNames[tierVal]}"!`
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// THÊM NHẬT KÝ CHĂM SÓC HÀNG LOẠT (BULK ADD CARE LOG)
router.post('/bulk-log', async (req, res) => {
    try {
        const { ids, note } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Chưa chọn khách hàng nào!' });
        }
        if (!note || !note.trim()) {
            return res.status(400).json({ success: false, error: 'Nội dung ghi chú không được để trống!' });
        }

        const numericIds = ids.map(x => Number(x)).filter(x => !isNaN(x) && x > 0);
        const finalNote = note.trim();

        await pool.query(`
            INSERT INTO customer_logs (customer_id, note)
            SELECT unnest($1::int[]), $2
        `, [numericIds, finalNote]);

        res.json({
            success: true,
            count: numericIds.length,
            message: `📝 Đã lưu nhật ký chăm sóc thành công cho ${numericIds.length} khách hàng!`
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// XÓA KHÁCH HÀNG ĐƠN LẺ
router.delete('/:id', async (req, res) => {
    try {
        if (!isAuthorizedAdmin(req)) {
            return res.status(403).json({ success: false, error: "⛔ TỪ CHỐI TRUY CẬP: Chỉ tài khoản Quản trị viên (Admin) mới có quyền thực hiện xóa khách hàng!" });
        }
        const { id } = req.params;
        await pool.query('DELETE FROM customer_logs WHERE customer_id = $1', [id]);
        await pool.query('DELETE FROM customer_gifts WHERE customer_id = $1', [id]);
        await pool.query('DELETE FROM customers WHERE id = $1', [id]);
        res.json({ success: true, message: 'Đã xóa khách hàng!' });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// LẤY LỊCH SỬ ĐƠN HÀNG & GIAO DỊCH THANH TOÁN CHI TIẾT
router.get('/:id/transactions', async (req, res) => {
    try {
        const custId = req.params.id;
        
        // 1. Lấy thông tin khách hàng kèm hạn mức nợ
        const custRes = await pool.query('SELECT name, full_name, COALESCE(debt_limit, 0) as debt_limit, reward_points FROM customers WHERE id = $1', [custId]);
        const cust = custRes.rows[0];
        const custName = cust ? (cust.full_name || cust.name) : null;
        
        // 2. Lấy danh sách toàn bộ đơn hàng chi tiết
        const ordersRes = await pool.query(`
            SELECT 
                id,
                order_code,
                created_at,
                dispatched_at,
                COALESCE(total_amount, 0) as total_amount,
                COALESCE(paid_amount, 0) as paid_amount,
                (COALESCE(total_amount, 0) - COALESCE(paid_amount, 0)) as debt_amount,
                status,
                payment_method,
                notes
            FROM orders 
            WHERE customer_id = $1
            ORDER BY id DESC
        `, [custId]);

        // 3. Lấy lịch sử giao dịch từ Sổ Nợ (debt_transactions theo customer_id)
        let debtRes = { rows: [] };
        try {
            debtRes = await pool.query(`
                SELECT 
                    id,
                    code,
                    created_at,
                    transaction_type,
                    CASE WHEN transaction_type = 'RECEIVE' THEN 'THU' ELSE 'CHI' END as type,
                    COALESCE(amount, 0) as amount,
                    order_id,
                    order_code,
                    notes,
                    payment_method
                FROM debt_transactions
                WHERE customer_id = $1
                ORDER BY created_at DESC, id DESC
            `, [custId]);
        } catch (tableError) {}

        // 4. Lấy lịch sử Thu/Chi từ Sổ Quỹ (cash_transactions móc theo tên khách hàng)
        let cashRes = { rows: [] };
        if (custName) {
            try {
                cashRes = await pool.query(`
                    SELECT 
                        id,
                        code,
                        created_at,
                        type,
                        COALESCE(CAST(amount AS NUMERIC), 0) as amount,
                        notes,
                        payment_method
                    FROM cash_transactions 
                    WHERE target_name ILIKE $1
                    ORDER BY id DESC
                `, [`%${custName}%`]);
            } catch (tableError) {}
        }

        // Hợp nhất danh sách phiếu thanh toán (Ưu tiên debt_transactions, loại trừ trùng lặp mã code)
        const seenCodes = new Set();
        const payments = [];
        for (const dt of debtRes.rows) {
            if (dt.code) seenCodes.add(dt.code);
            payments.push({
                id: dt.id,
                code: dt.code,
                created_at: dt.created_at,
                type: dt.type,
                amount: parseFloat(dt.amount) || 0,
                notes: dt.notes,
                payment_method: dt.payment_method || 'Chuyển Khoản',
                source: 'DEBT_BOOK'
            });
        }
        for (const ct of cashRes.rows) {
            if (ct.code && seenCodes.has(ct.code)) continue;
            if (ct.code) seenCodes.add(ct.code);
            payments.push({
                id: ct.id,
                code: ct.code,
                created_at: ct.created_at,
                type: ct.type,
                amount: parseFloat(ct.amount) || 0,
                notes: ct.notes,
                payment_method: ct.payment_method || 'Tiền mặt',
                source: 'CASH_BOOK'
            });
        }
        payments.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        // 5. Tính toán tổng hợp công nợ & phân bổ FIFO chuẩn xác 100% theo Sổ Nợ (Debt Book)
        const validOrders = ordersRes.rows.filter(o => 
            !['CANCELLED', 'RETURNED'].includes(o.status) && 
            (['SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED'].includes(o.status) || o.dispatched_at)
        );
        const totalSales = validOrders.reduce((sum, o) => sum + parseFloat(o.total_amount || 0), 0);
        
        let totalReceived = 0;
        let totalPaidOut = 0;
        for (const dt of debtRes.rows) {
            const amt = parseFloat(dt.amount || 0);
            if (dt.transaction_type === 'RECEIVE') totalReceived += amt;
            else if (dt.transaction_type === 'PAY') totalPaidOut += amt;
        }

        const totalDirectOrderPaid = validOrders.reduce((sum, o) => {
            const tot = Math.round(parseFloat(o.total_amount || 0));
            const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(o.paid_amount || 0))));
            return sum + dir;
        }, 0);

        const totalPaid = Math.round(Math.max(totalReceived, totalDirectOrderPaid));
        const currentDebt = Math.max(0, Math.round((totalSales + totalPaidOut) - totalPaid));
        const debtLimit = parseFloat(cust ? cust.debt_limit : 0) || 0;
        const isExceeded = debtLimit > 0 && currentDebt >= debtLimit;

        // Phân bổ FIFO từ Sổ Nợ sang từng đơn hàng của khách
        let excessPool = Math.max(0, totalPaid - totalDirectOrderPaid);
        const fifoOrderMap = new Map();
        const ledgerItems = [
            ...validOrders.map(r => {
                const tot = Math.round(parseFloat(r.total_amount || 0));
                const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(r.paid_amount || 0))));
                return { id: r.id, is_tx: false, created_at: r.created_at, total: tot, direct: dir, rem: Math.max(0, tot - dir) };
            }),
            ...debtRes.rows.filter(t => t.transaction_type === 'PAY').map(t => {
                const tot = Math.round(parseFloat(t.amount || 0));
                return { id: t.id, is_tx: true, created_at: t.created_at, total: tot, direct: 0, rem: Math.max(0, tot) };
            })
        ].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || (a.id - b.id));

        for (const item of ledgerItems) {
            const use = Math.min(excessPool, item.rem);
            excessPool -= use;
            if (!item.is_tx) {
                fifoOrderMap.set(item.id, {
                    direct: item.direct,
                    offset: use,
                    paid: item.direct + use,
                    remaining: item.rem - use
                });
            }
        }

        for (const o of ordersRes.rows) {
            const tot = Math.round(parseFloat(o.total_amount || 0));
            const dir = Math.min(tot, Math.max(0, Math.round(parseFloat(o.paid_amount || 0))));
            if (o.status === 'CANCELLED' || o.status === 'RETURNED') {
                o.direct_paid_amount = dir;
                o.fifo_offset_amount = 0;
                o.effective_paid_amount = dir;
                o.effective_debt_amount = 0;
                o.debt_amount = 0;
                o.is_fifo_settled = false;
            } else if (fifoOrderMap.has(o.id)) {
                const al = fifoOrderMap.get(o.id);
                o.direct_paid_amount = al.direct;
                o.fifo_offset_amount = al.offset;
                o.effective_paid_amount = al.paid;
                o.effective_debt_amount = al.remaining;
                o.paid_amount = al.paid;
                o.debt_amount = al.remaining;
                o.is_fifo_settled = al.offset > 0;
            } else {
                const rem = Math.max(0, tot - dir);
                o.direct_paid_amount = dir;
                o.fifo_offset_amount = 0;
                o.effective_paid_amount = dir;
                o.effective_debt_amount = rem;
                o.debt_amount = rem;
                o.is_fifo_settled = false;
            }
        }

        const unpaidOrders = validOrders.filter(o => parseFloat(o.effective_debt_amount ?? o.debt_amount ?? 0) > 0);

        // 6. Gộp dòng thời gian tổng hợp (Timeline)
        const timeline = [
            ...ordersRes.rows.map(o => ({
                type: 'ORDER',
                id: o.id,
                code: o.order_code,
                created_at: o.created_at,
                total_amount: o.total_amount,
                paid_amount: o.effective_paid_amount ?? o.paid_amount,
                direct_paid_amount: o.direct_paid_amount,
                fifo_offset_amount: o.fifo_offset_amount,
                debt_amount: o.effective_debt_amount ?? o.debt_amount,
                is_fifo_settled: o.is_fifo_settled,
                status: o.status,
                payment_method: o.payment_method,
                note: o.notes
            })),
            ...payments.map(p => ({
                type: 'CASH',
                id: p.id,
                code: p.code,
                created_at: p.created_at,
                total_amount: p.amount,
                paid_amount: p.amount,
                debt_amount: 0,
                status: p.type === 'THU' ? 'ĐÃ THU' : 'ĐÃ CHI',
                payment_method: p.payment_method,
                note: p.notes
            }))
        ];
        timeline.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        // Tự động kiểm tra và đồng bộ lại customers.current_debt nếu có sai lệch
        if (cust && parseFloat(cust.current_debt || 0) !== currentDebt) {
            syncCustomerBalance(pool, custId).catch(() => {});
        }

        res.json({ 
            success: true, 
            summary: {
                total_sales: totalSales,
                total_paid: totalPaid,
                current_debt: currentDebt,
                debt_limit: debtLimit,
                is_exceeded: isExceeded,
                unpaid_count: unpaidOrders.length,
                total_orders_count: ordersRes.rows.length
            },
            orders: ordersRes.rows,
            payments: payments,
            data: timeline
        });

    } catch (e) {
        console.error("API TX ERROR:", e);
        res.json({ success: false, error: e.message });
    }
});

// NHẬT KÝ CHĂM SÓC KHÁCH HÀNG & THEO DÕI SỰ CỐ BẢO HÀNH (LOGS)
router.get('/:id/logs', async (req, res) => {
    try {
        const { rows } = await pool.query(
            "SELECT id, customer_id, note, COALESCE(status, 'NOTE') as status, handler, created_at, updated_at FROM customer_logs WHERE customer_id = $1 ORDER BY created_at DESC, id DESC",
            [req.params.id]
        );
        res.json({ success: true, data: rows });
    } catch (e) {
        if (e.message && (e.message.includes('column "status"') || e.message.includes('customer_logs'))) {
            try {
                await pool.query(`
                    CREATE TABLE IF NOT EXISTS customer_logs (
                        id SERIAL PRIMARY KEY,
                        customer_id INT,
                        note TEXT,
                        status VARCHAR(50) DEFAULT 'NOTE',
                        handler VARCHAR(255),
                        created_at TIMESTAMP DEFAULT NOW(),
                        updated_at TIMESTAMP DEFAULT NOW()
                    );
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'NOTE';
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS handler VARCHAR(255);
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
                `);
                const retry = await pool.query(
                    "SELECT id, customer_id, note, COALESCE(status, 'NOTE') as status, handler, created_at, updated_at FROM customer_logs WHERE customer_id = $1 ORDER BY created_at DESC, id DESC",
                    [req.params.id]
                );
                return res.json({ success: true, data: retry.rows });
            } catch(e2) {}
        }
        res.json({ success: false, error: e.message, data: [] });
    }
});

router.post('/:id/logs', async (req, res) => {
    try {
        const { note, status, handler } = req.body;
        if (!note || !note.trim()) return res.json({ success: false, error: "Nội dung ghi chú không được để trống" });
        const finalStatus = (status || "NOTE").toUpperCase();
        const finalHandler = (handler || "").trim();

        try {
            const { rows } = await pool.query(
                "INSERT INTO customer_logs (customer_id, note, status, handler) VALUES ($1, $2, $3, $4) RETURNING *",
                [req.params.id, note.trim(), finalStatus, finalHandler]
            );
            return res.json({ success: true, data: rows[0], message: "Đã lưu nhật ký thành công!" });
        } catch (dbErr) {
            if (dbErr.message && (dbErr.message.includes('column "status"') || dbErr.message.includes('customer_logs'))) {
                await pool.query(`
                    CREATE TABLE IF NOT EXISTS customer_logs (
                        id SERIAL PRIMARY KEY,
                        customer_id INT,
                        note TEXT,
                        status VARCHAR(50) DEFAULT 'NOTE',
                        handler VARCHAR(255),
                        created_at TIMESTAMP DEFAULT NOW(),
                        updated_at TIMESTAMP DEFAULT NOW()
                    );
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'NOTE';
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS handler VARCHAR(255);
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
                `);
                const retry = await pool.query(
                    "INSERT INTO customer_logs (customer_id, note, status, handler) VALUES ($1, $2, $3, $4) RETURNING *",
                    [req.params.id, note.trim(), finalStatus, finalHandler]
                );
                return res.json({ success: true, data: retry.rows[0], message: "Đã lưu nhật ký thành công!" });
            }
            throw dbErr;
        }
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

router.put('/:id/logs/:logId/status', async (req, res) => {
    try {
        const { id, logId } = req.params;
        const { status, handler } = req.body;
        const finalStatus = (status || "RESOLVED").toUpperCase();

        try {
            await pool.query(
                "UPDATE customer_logs SET status = $1, handler = CASE WHEN $2 <> '' THEN $2 ELSE handler END, updated_at = NOW() WHERE id = $3 AND customer_id = $4",
                [finalStatus, handler || "", logId, id]
            );
            return res.json({ success: true, status: finalStatus, message: "Đã cập nhật trạng thái nhật ký!" });
        } catch(dbErr) {
            if (dbErr.message && dbErr.message.includes('column "status"')) {
                await pool.query(`
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'NOTE';
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS handler VARCHAR(255);
                    ALTER TABLE customer_logs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
                `);
                await pool.query(
                    "UPDATE customer_logs SET status = $1, handler = CASE WHEN $2 <> '' THEN $2 ELSE handler END, updated_at = NOW() WHERE id = $3 AND customer_id = $4",
                    [finalStatus, handler || "", logId, id]
                );
                return res.json({ success: true, status: finalStatus, message: "Đã cập nhật trạng thái nhật ký!" });
            }
            throw dbErr;
        }
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

router.delete('/:id/logs/:logId', async (req, res) => {
    try {
        const { id, logId } = req.params;
        await pool.query("DELETE FROM customer_logs WHERE id = $1 AND customer_id = $2", [logId, id]);
        res.json({ success: true, message: "Đã xóa nhật ký!" });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// QUÀ TẶNG / TRI ÂN KHÁCH HÀNG (GIFTS)
router.get('/:id/gifts', async (req, res) => {
    try {
        const { rows } = await pool.query(
            'SELECT id, customer_id, gift_name, gift_value, occasion, giver_name, note, gift_date FROM customer_gifts WHERE customer_id = $1 ORDER BY gift_date DESC, id DESC',
            [req.params.id]
        );
        res.json({ success: true, data: rows });
    } catch (e) {
        res.json({ success: false, error: e.message, data: [] });
    }
});

router.post('/:id/gifts', async (req, res) => {
    try {
        const { gift_name, gift_value, occasion, giver_name, note, gift_date } = req.body;
        if (!gift_name || !gift_name.trim()) return res.json({ success: false, error: 'Tên quà tặng không được để trống' });
        
        const finalOccasion = occasion && occasion.trim() ? occasion.trim() : 'Tri ân khách hàng';
        const finalGiver = giver_name && giver_name.trim() ? giver_name.trim() : 'SUNGO Team';
        const finalDate = gift_date ? new Date(gift_date) : new Date();

        const insert = await pool.query(
            'INSERT INTO customer_gifts (customer_id, gift_name, gift_value, occasion, giver_name, note, gift_date) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, gift_date',
            [req.params.id, gift_name.trim(), parseFloat(gift_value) || 0, finalOccasion, finalGiver, note || '', finalDate]
        );
        res.json({ success: true, id: insert.rows[0].id, data: insert.rows[0] });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

router.delete('/:id/gifts/:giftId', async (req, res) => {
    try {
        const { id, giftId } = req.params;
        await pool.query('DELETE FROM customer_gifts WHERE id = $1 AND customer_id = $2', [giftId, id]);
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// =========================================================================
// QUẢN LÝ LƯU TRỮ CHỨNG TỪ KHÁCH HÀNG CRM (CUSTOMER DOCUMENTS VAULT)
// 4 Nhóm chuẩn:
// 1. HOP_DONG: Hợp đồng đã ký
// 2. BAO_GIA_BAO_HANH: Báo giá kiêm bảo hành
// 3. PHIEU_XUAT_KHO: Phiếu xuất kho
// 4. HOA_DON_VAT: Hóa đơn VAT đã ký
// =========================================================================

// 1. Lấy danh sách chứng từ của khách hàng (kèm thống kê & gợi ý từ hệ thống)
router.get('/:id/documents', async (req, res) => {
    try {
        const customerId = parseInt(req.params.id);
        if (!customerId) return res.status(400).json({ success: false, error: 'Mã khách hàng không hợp lệ' });

        const { type, q } = req.query;
        let whereClauses = ['customer_id = $1'];
        let params = [customerId];
        let pIdx = 2;

        if (type && type !== 'ALL') {
            whereClauses.push(`doc_type = $${pIdx++}`);
            params.push(type.toUpperCase());
        }

        if (q && q.trim()) {
            whereClauses.push(`(title ILIKE $${pIdx} OR doc_number ILIKE $${pIdx} OR ref_code ILIKE $${pIdx} OR notes ILIKE $${pIdx} OR file_name ILIKE $${pIdx})`);
            params.push(`%${q.trim()}%`);
            pIdx++;
        }

        const querySql = `
            SELECT id, customer_id, doc_type, title, doc_number, 
                   to_char(doc_date, 'YYYY-MM-DD') as doc_date, 
                   ref_code, file_url, file_name, file_size, mime_type, 
                   notes, uploaded_by, 
                   to_char(created_at, 'YYYY-MM-DD HH24:MI') as created_at,
                   to_char(updated_at, 'YYYY-MM-DD HH24:MI') as updated_at
            FROM customer_documents
            WHERE ${whereClauses.join(' AND ')}
            ORDER BY doc_date DESC NULLS LAST, id DESC
        `;
        const { rows } = await pool.query(querySql, params);

        // Thống kê số lượng từng loại cho khách hàng này
        const statRes = await pool.query(`
            SELECT 
                COUNT(*)::int as total,
                COUNT(*) FILTER (WHERE doc_type = 'HOP_DONG')::int as count_hop_dong,
                COUNT(*) FILTER (WHERE doc_type = 'BAO_GIA_BAO_HANH')::int as count_bao_gia_bao_hanh,
                COUNT(*) FILTER (WHERE doc_type = 'PHIEU_XUAT_KHO')::int as count_phieu_xuat_kho,
                COUNT(*) FILTER (WHERE doc_type = 'HOA_DON_VAT')::int as count_hoa_don_vat
            FROM customer_documents
            WHERE customer_id = $1
        `, [customerId]);

        const stats = statRes.rows[0] || {
            total: 0,
            count_hop_dong: 0,
            count_bao_gia_bao_hanh: 0,
            count_phieu_xuat_kho: 0,
            count_hoa_don_vat: 0
        };

        // Gợi ý chứng từ có sẵn trong hệ thống (Hợp đồng, Đơn hàng có phiếu giao/xuất kho)
        let suggested = [];
        try {
            // A. Hợp đồng đã có file ký trong bảng contracts mà chưa có trong customer_documents
            const contractDocs = await pool.query(`
                SELECT c.id as ref_id, 'HOP_DONG' as doc_type, 
                       CONCAT('Hợp đồng ', c.contract_code, COALESCE(' - ' || c.contract_type, '')) as title,
                       c.contract_code as doc_number, c.order_code as ref_code,
                       to_char(c.created_at, 'YYYY-MM-DD') as doc_date,
                       c.signed_file_url as file_url, c.signed_file_name as file_name,
                       'Hợp đồng ký điện tử/bản scan từ phân hệ Hợp Đồng' as notes
                FROM contracts c
                WHERE c.customer_id = $1 
                  AND c.signed_file_url IS NOT NULL 
                  AND c.signed_file_url <> ''
                  AND NOT EXISTS (
                      SELECT 1 FROM customer_documents cd 
                      WHERE cd.customer_id = $1 AND cd.file_url = c.signed_file_url
                  )
                LIMIT 5
            `, [customerId]);

            // B. Đơn hàng có phiếu giao hàng/xuất kho delivery_proofs
            const orderDocs = await pool.query(`
                SELECT o.id as ref_id, 'PHIEU_XUAT_KHO' as doc_type,
                       CONCAT('Phiếu xuất/giao hàng đơn ', o.order_code) as title,
                       o.order_code as doc_number, o.order_code as ref_code,
                       to_char(o.created_at, 'YYYY-MM-DD') as doc_date,
                       o.delivery_proofs,
                       'Phiếu xuất/giao hàng lưu trữ từ đơn hàng' as notes
                FROM orders o
                WHERE o.customer_id = $1 
                  AND o.delivery_proofs IS NOT NULL 
                  AND jsonb_array_length(CASE WHEN jsonb_typeof(o.delivery_proofs) = 'array' THEN o.delivery_proofs ELSE '[]'::jsonb END) > 0
                LIMIT 5
            `, [customerId]);

            const formattedOrderProofs = [];
            for (const o of orderDocs.rows) {
                const proofs = Array.isArray(o.delivery_proofs) ? o.delivery_proofs : [];
                proofs.forEach((pUrl, idx) => {
                    if (typeof pUrl === 'string' && pUrl.trim()) {
                        formattedOrderProofs.push({
                            ref_id: o.ref_id,
                            doc_type: 'PHIEU_XUAT_KHO',
                            title: proofs.length > 1 ? `${o.title} (Ảnh ${idx + 1})` : o.title,
                            doc_number: o.doc_number,
                            ref_code: o.ref_code,
                            doc_date: o.doc_date,
                            file_url: pUrl,
                            file_name: path.basename(pUrl),
                            notes: o.notes
                        });
                    }
                });
            }

            suggested = [...contractDocs.rows, ...formattedOrderProofs];
        } catch (sugErr) {
            console.warn('Lỗi lấy suggested customer documents:', sugErr.message);
        }

        res.json({
            success: true,
            data: rows,
            stats,
            suggested
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 2. Tải lên chứng từ mới cho khách hàng (Hỗ trợ upload file trực tiếp hoặc gắn URL)
router.post('/:id/documents', (req, res, next) => {
    uploadDoc.single('file')(req, res, (err) => {
        if (err) {
            const msg = err.code === 'LIMIT_FILE_SIZE'
                ? 'Dung lượng file vượt quá giới hạn 50MB!'
                : ('Lỗi đọc file đính kèm: ' + (err.message || 'Không xác định'));
            return res.status(400).json({ success: false, error: msg });
        }
        next();
    });
}, async (req, res) => {
    try {
        const customerId = parseInt(req.params.id);
        if (!customerId) return res.status(400).json({ success: false, error: 'Mã khách hàng không hợp lệ' });

        let { doc_type, title, doc_number, doc_date, ref_code, notes, file_url, file_name, file_data } = req.body;

        const validTypes = ['HOP_DONG', 'BAO_GIA_BAO_HANH', 'PHIEU_XUAT_KHO', 'HOA_DON_VAT'];
        doc_type = String(doc_type || '').toUpperCase().trim();
        if (!validTypes.includes(doc_type)) {
            return res.status(400).json({ 
                success: false, 
                error: 'Loại chứng từ không hợp lệ! Vui lòng chọn: Hợp đồng đã ký, Báo giá kiêm bảo hành, Phiếu xuất kho, hoặc Hóa đơn VAT đã ký.' 
            });
        }

        let finalUrl = file_url || '';
        let finalFileName = file_name || '';
        let finalSize = 0;
        let finalMime = '';

        if (req.file) {
            finalFileName = Buffer.from(req.file.originalname || 'chung_tu', 'latin1').toString('utf8');
            // Nếu tên file bị lỗi encoding khi decode latin1->utf8 thì giữ nguyên originalname
            if (finalFileName.includes('\ufffd')) finalFileName = req.file.originalname;
            finalSize = req.file.size;
            finalMime = req.file.mimetype;
            if (/\.pdf$/i.test(finalFileName) && (!finalMime || finalMime === 'application/octet-stream')) {
                finalMime = 'application/pdf';
            }

            const uploadRes = await googleDriveService.uploadFile({
                buffer: req.file.buffer,
                originalname: finalFileName,
                mimetype: finalMime,
                subfolder: 'customer_documents'
            });

            if (!uploadRes || !uploadRes.url) {
                return res.status(500).json({ success: false, error: 'Tải file lên đám mây thất bại. Vui lòng thử lại!' });
            }
            finalUrl = uploadRes.url;
        } else if (file_data && typeof file_data === 'string' && file_data.startsWith('data:')) {
            const matches = file_data.match(/^data:([^;]+);base64,(.+)$/);
            if (matches) {
                finalMime = matches[1];
                const buffer = Buffer.from(matches[2], 'base64');
                finalSize = buffer.length;
                finalFileName = file_name || (`chung_tu_${customerId}_${Date.now()}` + (finalMime.includes('pdf') ? '.pdf' : '.jpg'));
                const uploadRes = await googleDriveService.uploadFile({
                    buffer,
                    originalname: finalFileName,
                    mimetype: finalMime,
                    subfolder: 'customer_documents'
                });
                if (uploadRes && uploadRes.url) {
                    finalUrl = uploadRes.url;
                }
            }
        }

        if (!finalUrl) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn hoặc kéo thả file chứng từ đính kèm (PDF, Ảnh scan, Word, Excel)!' });
        }

        if (!title || !title.trim()) {
            const fallbackTitle = finalFileName ? finalFileName.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ') : 'Chứng từ khách hàng';
            title = fallbackTitle;
        }

        const uploaderName = (req.user && (req.user.name || req.user.full_name || req.user.username)) || req.body.uploaded_by || 'Nhân viên';
        const finalDocDate = doc_date ? new Date(doc_date) : new Date();

        const insertQuery = `
            INSERT INTO customer_documents (
                customer_id, doc_type, title, doc_number, doc_date,
                ref_code, file_url, file_name, file_size, mime_type,
                notes, uploaded_by, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
            RETURNING *
        `;

        const result = await pool.query(insertQuery, [
            customerId, doc_type, title.trim(), (doc_number || '').trim(),
            finalDocDate, (ref_code || '').trim(), finalUrl, finalFileName,
            finalSize, finalMime, (notes || '').trim(), uploaderName
        ]);

        const newDoc = result.rows[0];

        // Ghi nhận vào nhật ký chăm sóc khách hàng (customer_logs)
        try {
            const typeLabels = {
                'HOP_DONG': 'Hợp đồng đã ký',
                'BAO_GIA_BAO_HANH': 'Báo giá kiêm bảo hành',
                'PHIEU_XUAT_KHO': 'Phiếu xuất kho',
                'HOA_DON_VAT': 'Hóa đơn VAT đã ký'
            };
            const typeLabel = typeLabels[doc_type] || doc_type;
            const logNote = `📁 [CHỨNG TỪ] Đã lưu ${typeLabel}: "${title.trim()}"${doc_number ? ` (Số: ${doc_number.trim()})` : ''}${ref_code ? ` - Mã LK: ${ref_code.trim()}` : ''}`;
            await pool.query(
                'INSERT INTO customer_logs (customer_id, note, status, handler, created_at, updated_at) VALUES ($1, $2, $3, $4, NOW(), NOW())',
                [customerId, logNote, 'RESOLVED', uploaderName]
            );
        } catch (logErr) {
            console.warn('Lỗi ghi log chứng từ:', logErr.message);
        }

        res.json({
            success: true,
            data: newDoc,
            message: 'Đã lưu chứng từ thành công!'
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 3. Nhập nhanh chứng từ từ gợi ý hệ thống (Hợp đồng / Phiếu xuất đơn hàng)
router.post('/:id/documents/import-suggested', async (req, res) => {
    try {
        const customerId = parseInt(req.params.id);
        if (!customerId) return res.status(400).json({ success: false, error: 'Mã khách hàng không hợp lệ' });

        const { doc_type, title, doc_number, doc_date, ref_code, file_url, file_name, notes } = req.body;
        if (!file_url || !title) {
            return res.status(400).json({ success: false, error: 'Thiếu thông tin chứng từ để lưu!' });
        }

        const uploaderName = (req.user && (req.user.name || req.user.full_name || req.user.username)) || 'Hệ thống';
        const finalDocDate = doc_date ? new Date(doc_date) : new Date();

        const insertQuery = `
            INSERT INTO customer_documents (
                customer_id, doc_type, title, doc_number, doc_date,
                ref_code, file_url, file_name, file_size, mime_type,
                notes, uploaded_by, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, '', $9, $10, NOW(), NOW())
            RETURNING *
        `;

        const result = await pool.query(insertQuery, [
            customerId, doc_type, title.trim(), (doc_number || '').trim(),
            finalDocDate, (ref_code || '').trim(), file_url, file_name || '',
            (notes || '').trim(), uploaderName
        ]);

        res.json({
            success: true,
            data: result.rows[0],
            message: 'Đã liên kết chứng từ vào hồ sơ khách hàng!'
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 4. Cập nhật thông tin chứng từ
router.put('/:id/documents/:docId', async (req, res) => {
    try {
        const customerId = parseInt(req.params.id);
        const docId = parseInt(req.params.docId);
        if (!customerId || !docId) return res.status(400).json({ success: false, error: 'Thông tin không hợp lệ' });

        const { doc_type, title, doc_number, doc_date, ref_code, notes } = req.body;
        if (!title || !title.trim()) {
            return res.status(400).json({ success: false, error: 'Tiêu đề không được để trống' });
        }

        const validTypes = ['HOP_DONG', 'BAO_GIA_BAO_HANH', 'PHIEU_XUAT_KHO', 'HOA_DON_VAT'];
        if (doc_type && !validTypes.includes(doc_type.toUpperCase())) {
            return res.status(400).json({ success: false, error: 'Loại chứng từ không hợp lệ' });
        }

        const updateRes = await pool.query(`
            UPDATE customer_documents
            SET doc_type = COALESCE($1, doc_type),
                title = $2,
                doc_number = $3,
                doc_date = COALESCE($4, doc_date),
                ref_code = $5,
                notes = $6,
                updated_at = NOW()
            WHERE id = $7 AND customer_id = $8
            RETURNING *
        `, [
            doc_type ? doc_type.toUpperCase() : null,
            title.trim(),
            (doc_number || '').trim(),
            doc_date ? new Date(doc_date) : null,
            (ref_code || '').trim(),
            (notes || '').trim(),
            docId,
            customerId
        ]);

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy chứng từ' });
        }

        res.json({
            success: true,
            data: updateRes.rows[0],
            message: 'Đã cập nhật chứng từ thành công!'
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// 5. Xóa chứng từ
router.delete('/:id/documents/:docId', async (req, res) => {
    try {
        const customerId = parseInt(req.params.id);
        const docId = parseInt(req.params.docId);
        if (!customerId || !docId) return res.status(400).json({ success: false, error: 'Thông tin không hợp lệ' });

        const findRes = await pool.query('SELECT title, doc_type, doc_number FROM customer_documents WHERE id = $1 AND customer_id = $2', [docId, customerId]);
        if (findRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy chứng từ' });
        }
        const doc = findRes.rows[0];

        await pool.query('DELETE FROM customer_documents WHERE id = $1 AND customer_id = $2', [docId, customerId]);

        // Ghi log
        try {
            const uploaderName = (req.user && (req.user.name || req.user.full_name || req.user.username)) || 'Nhân viên';
            await pool.query(
                'INSERT INTO customer_logs (customer_id, note, status, handler, created_at, updated_at) VALUES ($1, $2, $3, $4, NOW(), NOW())',
                [customerId, `🗑️ [CHỨNG TỪ] Đã xóa chứng từ "${doc.title}"`, 'RESOLVED', uploaderName]
            );
        } catch (logErr) {}

        res.json({ success: true, message: 'Đã xóa chứng từ thành công!' });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

module.exports = router;
