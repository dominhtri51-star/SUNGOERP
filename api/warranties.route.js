const express = require('express');
const router = express.Router();
const pool = require('../config/database.js');

// Tự động đảm bảo UNIQUE constraint trên warranties(serial_number) và PRIMARY KEY
(async () => {
    try {
        if (pool && typeof pool.query === 'function') {
            await pool.query(`
                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint c
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
                        WHERE c.conrelid = 'warranties'::regclass AND c.contype IN ('u', 'p') AND a.attname = 'serial_number'
                    ) THEN
                        ALTER TABLE warranties ADD CONSTRAINT warranties_serial_number_unique UNIQUE (serial_number);
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END $$;

                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint c
                        WHERE c.conrelid = 'warranties'::regclass AND c.contype = 'p'
                    ) THEN
                        ALTER TABLE warranties ADD PRIMARY KEY (id);
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    NULL;
                END $$;
            `);
        }
    } catch (e) {
        console.warn('Warranties constraint check warning:', e.message);
    }
})();

// Helper: Tách chuỗi nhiều mã Serial (hỗ trợ khoảng trắng, dấu phẩy, xuống dòng, dấu gạch ngang nối nhiều serial)
function splitSerialNumbers(rawStr) {
    if (!rawStr) return [];
    const tokens = String(rawStr)
        .split(/[\s,;\n/|]+/)
        .map(s => s.trim())
        .filter(Boolean);
    const result = [];
    for (const token of tokens) {
        if (token.includes('-')) {
            const parts = token.split('-').map(p => p.trim()).filter(Boolean);
            if (parts.length > 1 && parts.every(p => p.length >= 6 && (p.match(/\d/g) || []).length >= 3)) {
                result.push(...parts);
                continue;
            }
        }
        result.push(token);
    }
    return [...new Set(result)];
}

// Helper: Xác định chính xác số tháng bảo hành từ tên sản phẩm (VD: BH 18T, BH 12T) hoặc cấu hình dòng hàng
function resolveWarrantyMonths(productName, itemWarrantyMonths, warType) {
    if (warType === 'NO_WARRANTY') return 0;
    const name = String(productName || '');
    const mMonth = name.match(/\b(?:BH|BẢO\s*HÀNH)\s*(\d+)\s*(?:T|THÁNG|THANG)\b/i);
    if (mMonth && mMonth[1]) {
        const parsed = parseInt(mMonth[1], 10);
        if (parsed > 0) return parsed;
    }
    const mYear = name.match(/\b(?:BH|BẢO\s*HÀNH)\s*(\d+)\s*(?:NĂM|NAM)\b/i);
    if (mYear && mYear[1]) {
        const parsed = parseInt(mYear[1], 10);
        if (parsed > 0) return parsed * 12;
    }
    const itemMonths = parseInt(itemWarrantyMonths, 10);
    if (itemMonths > 0) return itemMonths;
    const lower = name.toLowerCase();
    if (lower.includes('tấm pin') || lower.includes('solar panel') || lower.includes('mono')) return 120;
    if (lower.includes('pin lưu trữ') || lower.includes('lithium') || lower.includes('lifepo4')) return 60;
    if (lower.includes('bơm') || lower.includes('pump')) return 24;
    return 24;
}

// Helper function để tính toán thông tin bảo hành (ngày hết hạn, số ngày còn lại, % đã dùng)
function calculateWarrantyMetrics(warranty) {
    const baseActivatedAt = warranty.resolved_order_date || warranty.activated_at || Date.now();
    if (warranty.status === 'NO_WARRANTY' || warranty.warranty_type === 'NO_WARRANTY' || parseInt(warranty.warranty_months, 10) === 0) {
        return {
            activated_at: baseActivatedAt,
            expiry_date: null,
            warranty_months: 0,
            is_valid: false,
            is_no_warranty: true,
            days_remaining: 0,
            percent_used: 100,
            status_text: 'GIÁ SỈ KHÔNG BẢO HÀNH (ĐẠI LÝ TỰ BẢO HÀNH)'
        };
    }

    const activatedAt = new Date(baseActivatedAt);
    const months = resolveWarrantyMonths(warranty.product_name, warranty.warranty_months, warranty.status);
    
    const expiryDate = new Date(activatedAt);
    expiryDate.setMonth(expiryDate.getMonth() + months);

    const now = new Date();
    const isValid = now <= expiryDate;
    const diffTime = expiryDate.getTime() - now.getTime();
    const daysRemaining = Math.max(0, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
    
    const totalDuration = expiryDate.getTime() - activatedAt.getTime();
    const usedDuration = Math.max(0, now.getTime() - activatedAt.getTime());
    let percentUsed = totalDuration > 0 ? Math.min(100, Math.max(0, Math.round((usedDuration / totalDuration) * 100))) : 100;
    if (!isValid) percentUsed = 100;

    return {
        activated_at: activatedAt,
        expiry_date: expiryDate,
        warranty_months: months,
        is_valid: isValid,
        is_no_warranty: false,
        days_remaining: daysRemaining,
        percent_used: percentUsed,
        status_text: isValid ? 'CÒN HIỆU LỰC' : 'HẾT HẠN BẢO HÀNH'
    };
}

// ==========================================
// 1. PUBLIC API: TRA CỨU MÃ SERIAL & TÌNH TRẠNG
// ==========================================
router.get('/public/check/:serial', async (req, res) => {
    try {
        const rawSerial = (req.params.serial || '').trim();
        if (!rawSerial) {
            return res.status(400).json({ success: false, error: 'Vui lòng cung cấp mã Serial!' });
        }

        // 1.1 Tìm trong bảng warranties (chính xác hoặc không phân biệt hoa thường)
        const wResult = await pool.query(`
            SELECT w.*, 
                   COALESCE(w.custom_product_name, p.product_name, w.sku, 'Thiết Bị Năng Lượng Mặt Trời') AS product_name,
                   p.category, p.image_url, p.doc_datasheet, p.doc_cocq, p.doc_catalog, p.doc_manual,
                   p.retail_price, p.unit,
                   COALESCE(w.order_code, o.order_code) as resolved_order_code,
                   COALESCE(o.customer_name, w.customer_name) as resolved_customer_name,
                   COALESCE(NULLIF(o.customer_phone, ''), w.customer_phone) as resolved_customer_phone,
                   COALESCE(o.created_at, w.activated_at) as resolved_order_date
            FROM warranties w 
            LEFT JOIN products p ON (LOWER(w.sku) = LOWER(p.sku) OR w.product_id = p.id)
            LEFT JOIN orders o ON (w.order_id = o.id OR (w.order_code IS NOT NULL AND w.order_code = o.order_code))
            WHERE LOWER(TRIM(w.serial_number)) = LOWER(TRIM($1))
            LIMIT 1
        `, [rawSerial]);

        if (wResult.rows.length > 0) {
            const w = wResult.rows[0];
            const isNoWarranty = (w.status === 'NO_WARRANTY' || parseInt(w.warranty_months, 10) === 0);
            const metrics = calculateWarrantyMetrics(w);

            // Lấy danh sách lịch sử lỗi / yêu cầu bảo hành
            const issuesResult = await pool.query(`
                SELECT id, request_code, serial_number, customer_name, customer_phone, 
                       detail, issue_type, error_code, images, priority, service_type, 
                       status, technician_notes, created_at, updated_at
                FROM warranty_issues 
                WHERE LOWER(TRIM(serial_number)) = LOWER(TRIM($1))
                ORDER BY created_at DESC
            `, [w.serial_number]);

            return res.json({
                success: true,
                found: true,
                is_activated: !isNoWarranty,
                is_no_warranty: isNoWarranty,
                message: isNoWarranty 
                    ? 'Sản phẩm bán theo giá sỉ không bảo hành. Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ. SUNGO từ chối bảo hành miễn phí.'
                    : 'Thiết bị chính hãng SUNGO đã được kích hoạt bảo hành điện tử.',
                data: {
                    ...w,
                    ...metrics,
                    is_no_warranty: isNoWarranty,
                    order_code: w.resolved_order_code || w.order_code,
                    customer_name: w.resolved_customer_name || w.customer_name,
                    customer_phone: w.resolved_customer_phone || w.customer_phone,
                    order_date: w.resolved_order_date || w.activated_at,
                    issues: issuesResult.rows
                }
            });
        }

        // 1.2 Kiểm tra xem Serial có trong Đơn Hàng xuất bán không -> Nếu có, TỰ ĐỘNG KÍCH HOẠT NGAY NGÀY BÁN ĐƠN HÀNG!
        const orderItemResult = await pool.query(`
            SELECT oi.serial_number, oi.warranty_type, oi.warranty_months, oi.note,
                   p.id as product_id, COALESCE(oi.sku, p.sku) as sku, COALESCE(oi.product_name, p.product_name, 'Thiết Bị Năng Lượng Mặt Trời') as product_name,
                   p.category, p.image_url, p.doc_datasheet, p.doc_cocq, p.doc_catalog, p.doc_manual,
                   p.retail_price, p.unit,
                   o.id as order_id, o.order_code, o.customer_name, o.customer_phone, o.created_at AS order_date
            FROM order_items oi
            LEFT JOIN products p ON oi.product_id = p.id
            LEFT JOIN orders o ON oi.order_id = o.id
            WHERE (LOWER(TRIM(oi.serial_number)) = LOWER(TRIM($1))
               OR LOWER(TRIM(oi.serial_number)) LIKE '%' || LOWER(TRIM($1)) || '%')
              AND COALESCE(o.status, '') NOT IN ('CANCELLED', 'RETURNED')
            ORDER BY o.created_at DESC NULLS LAST
            LIMIT 5
        `, [rawSerial]);

        // Tìm đúng dòng order_item chứa chính xác mã Serial này (hỗ trợ trường hợp nhập nhiều serial cách nhau bởi dấu cách / gạch ngang / dấu phẩy)
        const matchedItem = orderItemResult.rows.find(row => {
            const serialsInRow = splitSerialNumbers(row.serial_number).map(s => s.toLowerCase());
            return serialsInRow.includes(rawSerial.toLowerCase()) || String(row.serial_number || '').trim().toLowerCase() === rawSerial.toLowerCase();
        }) || orderItemResult.rows[0];

        if (matchedItem) {
            const item = matchedItem;
            const isNoWarranty = (item.warranty_type === 'NO_WARRANTY');
            const saleDate = item.order_date ? new Date(item.order_date) : new Date();
            const custName = item.customer_name || 'Khách hàng SUNGO';
            const custPhone = item.customer_phone || '';

            if (isNoWarranty) {
                try {
                    await pool.query(`
                        INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, notes, order_id, order_code)
                        VALUES ($1, $2, $3, $4, 0, $5, $6, 'NO_WARRANTY', 'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ', $7, $8)
                        ON CONFLICT (serial_number) DO UPDATE
                        SET status = 'NO_WARRANTY', warranty_months = 0, activated_at = EXCLUDED.activated_at, notes = 'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ', order_id = EXCLUDED.order_id, order_code = EXCLUDED.order_code, customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name), customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone)
                    `, [rawSerial, item.sku, custName, custPhone, saleDate, item.product_id, item.order_id, item.order_code]);
                } catch(insErr) {}

                return res.json({
                    success: true,
                    found: true,
                    is_activated: false,
                    is_no_warranty: true,
                    message: 'Thiết bị bán theo giá sỉ không bảo hành. Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ. SUNGO từ chối bảo hành miễn phí.',
                    data: {
                        serial_number: rawSerial,
                        product_name: item.product_name,
                        sku: item.sku,
                        status: 'NO_WARRANTY',
                        status_text: 'GIÁ SỈ KHÔNG BẢO HÀNH (ĐẠI LÝ TỰ BẢO HÀNH)',
                        is_valid: false,
                        is_no_warranty: true,
                        order_code: item.order_code,
                        customer_name: custName,
                        customer_phone: custPhone,
                        order_date: saleDate,
                        issues: []
                    }
                });
            }

            // TỰ ĐỘNG KÍCH HOẠT BẢO HÀNH NGAY NGÀY BÁN HÀNG (orders.created_at)
            const warMonths = resolveWarrantyMonths(item.product_name, item.warranty_months, 'STANDARD');
            let insertedWarranty = null;
            try {
                const upRes = await pool.query(`
                    INSERT INTO warranties (serial_number, sku, customer_name, customer_phone, warranty_months, activated_at, product_id, status, order_id, order_code)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8, $9)
                    ON CONFLICT (serial_number) DO UPDATE
                    SET customer_name = COALESCE(EXCLUDED.customer_name, warranties.customer_name),
                        customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), warranties.customer_phone),
                        sku = COALESCE(EXCLUDED.sku, warranties.sku),
                        product_id = COALESCE(EXCLUDED.product_id, warranties.product_id),
                        warranty_months = EXCLUDED.warranty_months,
                        activated_at = EXCLUDED.activated_at,
                        status = 'ACTIVE',
                        order_id = COALESCE(EXCLUDED.order_id, warranties.order_id),
                        order_code = COALESCE(EXCLUDED.order_code, warranties.order_code)
                    RETURNING *
                `, [rawSerial, item.sku, custName, custPhone, warMonths, saleDate, item.product_id, item.order_id, item.order_code]);
                insertedWarranty = upRes.rows[0];
            } catch (autoErr) {
                console.warn('[Auto-Activate Warranty] Warning:', autoErr.message);
            }

            const wObj = {
                ...(insertedWarranty || {}),
                serial_number: rawSerial,
                sku: item.sku,
                product_id: item.product_id,
                product_name: item.product_name,
                category: item.category,
                image_url: item.image_url,
                doc_datasheet: item.doc_datasheet,
                doc_cocq: item.doc_cocq,
                doc_catalog: item.doc_catalog,
                doc_manual: item.doc_manual,
                retail_price: item.retail_price,
                unit: item.unit,
                customer_name: custName,
                customer_phone: custPhone,
                order_id: item.order_id,
                order_code: item.order_code,
                activated_at: saleDate,
                resolved_order_date: saleDate,
                warranty_months: warMonths,
                status: 'ACTIVE'
            };
            const metrics = calculateWarrantyMetrics(wObj);

            const issuesResult = await pool.query(`
                SELECT id, request_code, serial_number, customer_name, customer_phone, 
                       detail, issue_type, error_code, images, priority, service_type, 
                       status, technician_notes, created_at, updated_at
                FROM warranty_issues 
                WHERE LOWER(TRIM(serial_number)) = LOWER(TRIM($1))
                ORDER BY created_at DESC
            `, [rawSerial]);

            return res.json({
                success: true,
                found: true,
                is_activated: true,
                is_no_warranty: false,
                message: 'Thiết bị chính hãng SUNGO đã được kích hoạt bảo hành điện tử.',
                data: {
                    ...wObj,
                    ...metrics,
                    is_no_warranty: false,
                    order_date: saleDate,
                    issues: issuesResult.rows
                }
            });
        }

        // 1.3 Không tìm thấy
        return res.json({
            success: true,
            found: false,
            message: 'Không tìm thấy thông tin trên hệ thống cho mã Serial này.'
        });

    } catch (err) {
        console.error('Lỗi kiểm tra bảo hành:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 2. PUBLIC API: TRA CỨU THEO SỐ ĐIỆN THOẠI
// ==========================================
router.get('/public/by-phone/:phone', async (req, res) => {
    try {
        const rawPhone = (req.params.phone || '').trim().replace(/[\s\.\-]/g, '');
        if (!rawPhone || rawPhone.length < 8) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập số điện thoại hợp lệ (tối thiểu 8 số)!' });
        }

        const result = await pool.query(`
            SELECT w.*, 
                   COALESCE(w.custom_product_name, p.product_name, w.sku, 'Thiết Bị Năng Lượng Mặt Trời') AS product_name,
                   p.category, p.image_url,
                   COALESCE(o.customer_name, w.customer_name) AS resolved_customer_name,
                   COALESCE(NULLIF(o.customer_phone, ''), w.customer_phone) AS resolved_customer_phone,
                   COALESCE(o.created_at, w.activated_at) AS resolved_order_date,
                   (SELECT COUNT(*) FROM warranty_issues i WHERE LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))) AS issue_count
            FROM warranties w 
            LEFT JOIN products p ON (LOWER(w.sku) = LOWER(p.sku) OR w.product_id = p.id)
            LEFT JOIN orders o ON (w.order_id = o.id OR (w.order_code IS NOT NULL AND w.order_code = o.order_code))
            WHERE REPLACE(REPLACE(REPLACE(COALESCE(NULLIF(w.customer_phone, ''), o.customer_phone, ''), ' ', ''), '.', ''), '-', '') LIKE '%' || $1 || '%'
            ORDER BY COALESCE(o.created_at, w.activated_at) DESC
        `, [rawPhone]);

        const list = result.rows.map(w => ({
            ...w,
            customer_name: w.resolved_customer_name || w.customer_name,
            customer_phone: w.resolved_customer_phone || w.customer_phone,
            ...calculateWarrantyMetrics(w)
        }));

        res.json({
            success: true,
            count: list.length,
            data: list
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 3. PUBLIC API: KÍCH HOẠT BẢO HÀNH ĐIỆN TỬ
// ==========================================
router.post('/public/activate', async (req, res) => {
    try {
        const {
            serial_number,
            product_name,
            sku,
            product_id,
            customer_name,
            customer_phone,
            customer_address,
            customer_email,
            purchase_date,
            installation_date,
            proof_image,
            notes
        } = req.body;

        const cleanSerial = (serial_number || '').trim().toUpperCase();
        const cleanName = (customer_name || '').trim();
        const cleanPhone = (customer_phone || '').trim();
        const cleanProductName = (product_name || '').trim();

        if (!cleanSerial) return res.status(400).json({ success: false, error: 'Vui lòng nhập mã Serial thiết bị!' });
        if (!cleanName) return res.status(400).json({ success: false, error: 'Vui lòng nhập họ và tên khách hàng!' });
        if (!cleanPhone) return res.status(400).json({ success: false, error: 'Vui lòng nhập số điện thoại khách hàng!' });

        // Kiểm tra xem Serial đã được kích hoạt hoặc thuộc diện Không Bảo Hành không
        const checkExisting = await pool.query(
            'SELECT serial_number, status, notes, order_code, customer_name, activated_at FROM warranties WHERE LOWER(TRIM(serial_number)) = LOWER(TRIM($1))',
            [cleanSerial]
        );

        if (checkExisting.rows.length > 0) {
            const existed = checkExisting.rows[0];
            if (existed.status === 'NO_WARRANTY') {
                return res.status(400).json({
                    success: false,
                    error: `Mã Serial ${cleanSerial} thuộc gói đơn hàng bán sỉ ${existed.order_code ? 'đơn ' + existed.order_code : ''} không kèm bảo hành (Đại lý ${existed.customer_name || 'mua sỉ'} tự chịu trách nhiệm bảo hành với khách lẻ). SUNGO từ chối kích hoạt bảo hành điện tử miễn phí!`
                });
            }
            const actDate = new Date(existed.activated_at).toLocaleDateString('vi-VN');
            return res.status(400).json({
                success: false,
                error: `Mã Serial ${cleanSerial} đã được kích hoạt bảo hành vào ngày ${actDate} (Chủ sở hữu: ${existed.customer_name}).`
            });
        }

        // Kiểm tra chốt chặn trong đơn hàng xuất kho
        const checkOrderItem = await pool.query(`
            SELECT oi.serial_number, oi.warranty_type, o.order_code, o.customer_name 
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            WHERE (LOWER(TRIM(oi.serial_number)) = LOWER(TRIM($1)) OR LOWER(TRIM(oi.serial_number)) LIKE '%' || LOWER(TRIM($1)) || '%')
              AND oi.warranty_type = 'NO_WARRANTY'
            LIMIT 1
        `, [cleanSerial]);

        if (checkOrderItem.rows.length > 0) {
            const oiNo = checkOrderItem.rows[0];
            return res.status(400).json({
                success: false,
                error: `Mã Serial ${cleanSerial} đã được xuất bán theo đơn hàng sỉ ${oiNo.order_code} cho đại lý "${oiNo.customer_name}" với cam kết KHÔNG BẢO HÀNH (Đại lý tự chịu trách nhiệm bảo hành). Thiết bị không đủ điều kiện kích hoạt bảo hành miễn phí từ SUNGO!`
            });
        }

        // Xác định số tháng bảo hành dựa theo sản phẩm hoặc tên thiết bị
        let warrantyMonths = 60; // 5 năm mặc định
        let finalSku = sku || '';
        let finalProductId = product_id || null;

        if (finalSku || finalProductId || cleanProductName) {
            const pQuery = finalProductId 
                ? await pool.query('SELECT id, sku, product_name, category FROM products WHERE id = $1', [finalProductId])
                : finalSku 
                    ? await pool.query('SELECT id, sku, product_name, category FROM products WHERE LOWER(sku) = LOWER($1)', [finalSku])
                    : await pool.query('SELECT id, sku, product_name, category FROM products WHERE LOWER(product_name) = LOWER($1) OR LOWER(product_name) LIKE $2 LIMIT 1', [cleanProductName, '%' + cleanProductName.toLowerCase() + '%']);
            
            if (pQuery.rows.length > 0) {
                const p = pQuery.rows[0];
                if (!finalSku) finalSku = p.sku;
                if (!finalProductId) finalProductId = p.id;
                const cat = (p.category || '').toLowerCase();
                const name = (p.product_name || '').toLowerCase();
                if (cat.includes('pin') || name.includes('pin') || cat.includes('panel')) {
                    warrantyMonths = 120; // 10-12 năm cho pin
                } else if (cat.includes('bơm') || name.includes('bơm') || name.includes('pump')) {
                    warrantyMonths = 36; // 3 năm cho bơm
                }
            } else if (cleanProductName) {
                const lowerName = cleanProductName.toLowerCase();
                if (lowerName.includes('pin') || lowerName.includes('panel')) {
                    warrantyMonths = 120;
                } else if (lowerName.includes('bơm') || lowerName.includes('pump')) {
                    warrantyMonths = 36;
                }
            }
        }

        // Tính ngày hết hạn
        const now = new Date();
        const expiryDate = new Date(now);
        expiryDate.setMonth(expiryDate.getMonth() + warrantyMonths);

        const insertRes = await pool.query(`
            INSERT INTO warranties (
                serial_number, sku, product_id, custom_product_name, customer_name, customer_phone, customer_address, customer_email,
                purchase_date, installation_date, proof_image, notes, warranty_months,
                activated_at, expiry_date, status
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, $13,
                CURRENT_TIMESTAMP, $14, 'ACTIVE'
            ) RETURNING *
        `, [
            cleanSerial,
            finalSku,
            finalProductId,
            cleanProductName || null,
            cleanName,
            cleanPhone,
            customer_address || '',
            customer_email || '',
            purchase_date ? new Date(purchase_date) : now,
            installation_date ? new Date(installation_date) : now,
            proof_image || '',
            notes || 'Kích hoạt trực tuyến qua Cổng Bảo Hành',
            warrantyMonths,
            expiryDate
        ]);

        const newWarranty = insertRes.rows[0];

        // Lấy lại kèm tên sản phẩm
        const detailRes = await pool.query(`
            SELECT w.*, COALESCE(w.custom_product_name, p.product_name, w.sku, 'Thiết Bị Năng Lượng Mặt Trời') AS product_name, p.category, p.image_url
            FROM warranties w
            LEFT JOIN products p ON (w.sku = p.sku OR w.product_id = p.id)
            WHERE w.serial_number = $1
        `, [cleanSerial]);

        const fullWarranty = detailRes.rows[0] || newWarranty;

        res.json({
            success: true,
            message: '🎉 Kích hoạt bảo hành điện tử thành công!',
            warranty: {
                ...fullWarranty,
                ...calculateWarrantyMetrics(fullWarranty)
            }
        });

    } catch (err) {
        console.error('Lỗi kích hoạt bảo hành:', err);
        if (err.code === '23505') {
            return res.status(400).json({ success: false, error: 'Mã Serial này đã tồn tại trên hệ thống!' });
        }
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 4. PUBLIC API: TẠO YÊU CẦU BẢO HÀNH / BÁO SỰ CỐ
// ==========================================
router.post('/public/claim', async (req, res) => {
    try {
        const {
            serial_number,
            customer_name,
            customer_phone,
            customer_address,
            detail,
            error_code,
            issue_type,
            priority,
            service_type,
            images
        } = req.body;

        const cleanSerial = (serial_number || '').trim().toUpperCase();
        const cleanName = (customer_name || '').trim();
        const cleanPhone = (customer_phone || '').trim();
        const cleanDetail = (detail || '').trim();

        if (!cleanSerial) return res.status(400).json({ success: false, error: 'Vui lòng nhập mã Serial thiết bị!' });
        if (!cleanName) return res.status(400).json({ success: false, error: 'Vui lòng nhập họ và tên người liên hệ!' });
        if (!cleanPhone) return res.status(400).json({ success: false, error: 'Vui lòng nhập số điện thoại liên hệ!' });
        if (!cleanDetail) return res.status(400).json({ success: false, error: 'Vui lòng mô tả chi tiết sự cố gặp phải!' });

        // Tạo mã Ticket Request Code duy nhất
        const randomNum = Math.floor(100000 + Math.random() * 900000);
        const currentYear = new Date().getFullYear();
        const requestCode = `BH-${currentYear}-${randomNum}`;

        const imageJson = Array.isArray(images) ? JSON.stringify(images) : JSON.stringify(images ? [images] : []);

        const result = await pool.query(`
            INSERT INTO warranty_issues (
                serial_number, request_code, customer_name, customer_phone, customer_address,
                detail, error_code, issue_type, priority, service_type, images,
                status, technician_notes, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10, $11::jsonb,
                'Đang tiếp nhận', 'Hệ thống đã ghi nhận yêu cầu bảo hành từ khách hàng',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            ) RETURNING *
        `, [
            cleanSerial,
            requestCode,
            cleanName,
            cleanPhone,
            customer_address || '',
            cleanDetail,
            error_code || '',
            issue_type || 'Sự cố thiết bị',
            priority || 'BINH_THUONG',
            service_type || 'GUI_TRUNG_TAM',
            imageJson
        ]);

        res.json({
            success: true,
            request_code: requestCode,
            issue: result.rows[0],
            message: '✅ Gửi yêu cầu bảo hành thành công! Kỹ thuật viên SUNGO sẽ liên hệ sớm nhất.'
        });

    } catch (err) {
        console.error('Lỗi tạo yêu cầu bảo hành:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 5. PUBLIC API: TRA CỨU TIẾN ĐỘ TICKET YÊU CẦU
// ==========================================
router.get('/public/claim/:code', async (req, res) => {
    try {
        const code = (req.params.code || '').trim();
        if (!code) return res.status(400).json({ success: false, error: 'Vui lòng cung cấp mã yêu cầu!' });

        const result = await pool.query(`
            SELECT i.*, 
                   w.customer_name AS original_owner, w.activated_at, w.warranty_months,
                   p.product_name, p.sku, p.category, p.image_url
            FROM warranty_issues i
            LEFT JOIN warranties w ON LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))
            LEFT JOIN products p ON (w.sku = p.sku OR w.product_id = p.id)
            WHERE LOWER(TRIM(i.request_code)) = LOWER(TRIM($1)) OR i.id::text = $1
            LIMIT 1
        `, [code]);

        if (result.rows.length === 0) {
            return res.json({ success: true, found: false, message: 'Không tìm thấy phiếu yêu cầu bảo hành với mã này.' });
        }

        res.json({
            success: true,
            found: true,
            data: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Đảm bảo các cột bổ sung cho phiếu tạo nhanh bởi nhân viên
let quickClaimColsReady = null;
function ensureQuickClaimCols() {
    if (!quickClaimColsReady) {
        quickClaimColsReady = (async () => {
            await pool.query(`ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS custom_product_name TEXT DEFAULT ''`).catch(() => {});
            await pool.query(`ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(150) DEFAULT ''`).catch(() => {});
        })().catch(() => { quickClaimColsReady = null; });
    }
    return quickClaimColsReady;
}

// ==========================================
// 6. ADMIN API: TẤT CẢ PHIẾU YÊU CẦU BẢO HÀNH (CLAIMS / TICKETS)
// ==========================================
router.get('/claims/all', async (req, res) => {
    try {
        await ensureQuickClaimCols();
        const { status, priority, search } = req.query;
        let conditions = [];
        let params = [];

        if (status && status !== 'all') {
            params.push(status);
            conditions.push(`i.status = $${params.length}`);
        }

        if (priority && priority !== 'all') {
            params.push(priority);
            conditions.push(`i.priority = $${params.length}`);
        }

        if (search) {
            params.push(`%${search.trim().toLowerCase()}%`);
            conditions.push(`(
                LOWER(COALESCE(i.request_code, '')) LIKE $${params.length} OR 
                LOWER(COALESCE(i.serial_number, '')) LIKE $${params.length} OR 
                LOWER(COALESCE(i.customer_name, '')) LIKE $${params.length} OR 
                LOWER(COALESCE(i.customer_phone, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.custom_product_name, '')) LIKE $${params.length}
            )`);
        }

        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const result = await pool.query(`
            SELECT i.*, 
                   COALESCE(NULLIF(i.custom_product_name, ''), NULLIF(w.custom_product_name, ''), p.product_name, 'Thiết Bị Năng Lượng') AS product_name,
                   p.sku, p.image_url,
                   w.activated_at, w.warranty_months
            FROM warranty_issues i
            LEFT JOIN warranties w ON LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))
            LEFT JOIN products p ON (w.sku = p.sku OR w.product_id = p.id)
            ${whereSql}
            ORDER BY i.created_at DESC
        `, params);

        res.json({ success: true, count: result.rows.length, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 6.5 STAFF API: TẠO PHIẾU BẢO HÀNH NHANH (NHÂN VIÊN LÊN THAY KHÁCH)
// ==========================================
router.post('/claims/quick', async (req, res) => {
    try {
        await ensureQuickClaimCols();
        const {
            serial_number,
            product_name,
            customer_name,
            customer_phone,
            customer_address,
            detail,
            error_code,
            issue_type,
            priority,
            service_type,
            status,
            technician_notes,
            images
        } = req.body || {};

        const cleanName = String(customer_name || '').trim();
        const cleanPhone = String(customer_phone || '').trim();
        const cleanDetail = String(detail || '').trim();
        const cleanProduct = String(product_name || '').trim();
        let cleanSerial = String(serial_number || '').trim().toUpperCase();

        if (!cleanName) return res.status(400).json({ success: false, error: 'Vui lòng nhập tên khách hàng!' });
        if (!cleanPhone) return res.status(400).json({ success: false, error: 'Vui lòng nhập số điện thoại khách hàng!' });
        if (!cleanDetail) return res.status(400).json({ success: false, error: 'Vui lòng nhập mô tả lỗi / sự cố!' });
        if (!cleanSerial) {
            cleanSerial = `NO-SN-${Date.now().toString().slice(-6)}`;
        }

        const staffName = (req.user && (req.user.full_name || req.user.username)) || 'Nhân viên';
        const randomNum = Math.floor(100000 + Math.random() * 900000);
        const currentYear = new Date().getFullYear();
        const requestCode = `BH-${currentYear}-${randomNum}`;
        const imageJson = Array.isArray(images) ? JSON.stringify(images.filter(Boolean)) : JSON.stringify([]);
        const allowedStatuses = new Set(['Đang tiếp nhận', 'Chờ linh kiện', 'Đang sửa chữa', 'Đã hoàn thành']);
        const finalStatus = allowedStatuses.has(status) ? status : 'Đang tiếp nhận';
        const finalTechNote = String(technician_notes || '').trim() || `Nhân viên ${staffName} tạo phiếu bảo hành thay khách`;

        const result = await pool.query(`
            INSERT INTO warranty_issues (
                serial_number, request_code, customer_name, customer_phone, customer_address,
                custom_product_name, created_by_name,
                detail, error_code, issue_type, priority, service_type, images,
                status, technician_notes, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7,
                $8, $9, $10, $11, $12, $13::jsonb,
                $14, $15,
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            ) RETURNING *
        `, [
            cleanSerial,
            requestCode,
            cleanName,
            cleanPhone,
            String(customer_address || '').trim(),
            cleanProduct,
            staffName,
            cleanDetail,
            String(error_code || '').trim(),
            String(issue_type || 'Sự cố thiết bị').trim(),
            priority === 'KHAN_CAP' ? 'KHAN_CAP' : 'BINH_THUONG',
            service_type || 'GUI_TRUNG_TAM',
            imageJson,
            finalStatus,
            finalTechNote
        ]);

        res.json({
            success: true,
            request_code: requestCode,
            issue: result.rows[0],
            message: `✅ Đã tạo phiếu bảo hành ${requestCode} thay khách hàng thành công!`
        });
    } catch (err) {
        console.error('[Warranty] POST /claims/quick error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 6.6 ADMIN API: XÓA PHIẾU YÊU CẦU BẢO HÀNH (CHỈ ADMIN / GIÁM ĐỐC)
// ==========================================
router.delete('/claims/:id', async (req, res) => {
    try {
        const role = String(req.user?.role || '').toUpperCase();
        if (!['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR', 'TONG_GIAM_DOC'].includes(role)) {
            return res.status(403).json({ success: false, error: 'Chỉ Quản trị viên / Giám đốc mới có quyền xóa phiếu bảo hành.' });
        }
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ success: false, error: 'ID phiếu không hợp lệ' });
        await pool.query(`DELETE FROM warranty_issues WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 7. ADMIN API: CẬP NHẬT TRẠNG THÁI & PHẢN HỒI PHIẾU YÊU CẦU
// ==========================================
router.put('/claims/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { status, technician_notes, priority, service_type, detail } = req.body;

        const updateRes = await pool.query(`
            UPDATE warranty_issues 
            SET status = COALESCE($1, status),
                technician_notes = COALESCE($2, technician_notes),
                priority = COALESCE($3, priority),
                service_type = COALESCE($4, service_type),
                detail = COALESCE($5, detail),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $6
            RETURNING *
        `, [status, technician_notes, priority, service_type, detail, id]);

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu yêu cầu!' });
        }

        res.json({ success: true, message: 'Cập nhật phiếu yêu cầu thành công!', data: updateRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 8. ADMIN API: LẤY DANH SÁCH TOÀN BỘ BẢO HÀNH
// ==========================================
router.get('/', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT w.*, 
                   COALESCE(w.custom_product_name, p.product_name, w.sku, 'Thiết Bị Năng Lượng Mặt Trời') AS product_name,
                   p.category, p.image_url,
                   COALESCE(o.customer_name, w.customer_name) AS resolved_customer_name,
                   COALESCE(NULLIF(o.customer_phone, ''), w.customer_phone) AS resolved_customer_phone,
                   COALESCE(o.created_at, w.activated_at) AS resolved_order_date,
                   COALESCE(
                       (SELECT json_agg(
                           json_build_object(
                               'id', i.id, 
                               'request_code', i.request_code,
                               'detail', i.detail, 
                               'status', i.status,
                               'technician_notes', i.technician_notes,
                               'created_at', i.created_at
                           ) ORDER BY i.created_at ASC
                       ) 
                       FROM warranty_issues i 
                       WHERE LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))), 
                       '[]'::json
                   ) AS issues
            FROM warranties w 
            LEFT JOIN products p ON (w.sku = p.sku OR w.product_id = p.id)
            LEFT JOIN orders o ON (w.order_id = o.id OR (w.order_code IS NOT NULL AND w.order_code = o.order_code))
            ORDER BY COALESCE(o.created_at, w.activated_at) DESC
        `);

        const formatted = result.rows.map(w => ({
            ...w,
            customer_name: w.resolved_customer_name || w.customer_name,
            customer_phone: w.resolved_customer_phone || w.customer_phone,
            ...calculateWarrantyMetrics(w)
        }));

        res.json({ success: true, data: formatted });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// ==========================================
// 9. ADMIN API: TÌM KIẾM 1 THIẾT BỊ THEO SERIAL
// ==========================================
router.get('/:serial', async (req, res) => {
    try {
        const result = await pool.query(`
             SELECT w.*, 
                    COALESCE(w.custom_product_name, p.product_name, w.sku, 'Thiết Bị Năng Lượng Mặt Trời') AS product_name,
                    p.category, p.image_url,
                    COALESCE(o.customer_name, w.customer_name) AS resolved_customer_name,
                    COALESCE(NULLIF(o.customer_phone, ''), w.customer_phone) AS resolved_customer_phone,
                    COALESCE(o.created_at, w.activated_at) AS resolved_order_date,
                    COALESCE(
                        (SELECT json_agg(
                            json_build_object(
                                'id', i.id, 
                                'request_code', i.request_code,
                                'detail', i.detail, 
                                'status', i.status,
                                'technician_notes', i.technician_notes,
                                'created_at', i.created_at
                            ) ORDER BY i.created_at ASC
                        ) 
                        FROM warranty_issues i 
                        WHERE LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))), 
                        '[]'::json
                    ) AS issues
             FROM warranties w 
             LEFT JOIN products p ON (w.sku = p.sku OR w.product_id = p.id)
             LEFT JOIN orders o ON (w.order_id = o.id OR (w.order_code IS NOT NULL AND w.order_code = o.order_code))
             WHERE LOWER(TRIM(w.serial_number)) = LOWER(TRIM($1))
            `,
            [req.params.serial]
        );
        if (result.rows.length === 0) {
            return res.json({ success: true, found: false });
        }
        const w = result.rows[0];
        res.json({
            success: true,
            found: true,
            data: {
                ...w,
                customer_name: w.resolved_customer_name || w.customer_name,
                customer_phone: w.resolved_customer_phone || w.customer_phone,
                ...calculateWarrantyMetrics(w)
            }
        });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// ==========================================
// 10. ADMIN API: THÊM CHI TIẾT LỖI MỚI (NỘI BỘ)
// ==========================================
router.post('/:serial/issues', async (req, res) => {
    try {
        const { detail, status, technician_notes } = req.body;
        const serial = req.params.serial;
        const randomNum = Math.floor(100000 + Math.random() * 900000);
        const requestCode = `BH-${new Date().getFullYear()}-${randomNum}`;
        
        await pool.query(
            `INSERT INTO warranty_issues (serial_number, request_code, detail, status, technician_notes, created_at, updated_at) 
             VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            [serial, requestCode, detail, status || 'Đang tiếp nhận', technician_notes || '']
        );
        res.json({ success: true, request_code: requestCode });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// ==========================================
// 11. ADMIN API: CẬP NHẬT THÔNG TIN LỖI ĐÃ CÓ
// ==========================================
router.put('/issues/:id', async (req, res) => {
    try {
        const { detail, status, technician_notes } = req.body;
        const id = req.params.id;
        
        await pool.query(
            `UPDATE warranty_issues 
             SET detail = COALESCE($1, detail), 
                 status = COALESCE($2, status),
                 technician_notes = COALESCE($3, technician_notes),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $4`,
            [detail, status, technician_notes, id]
        );
        res.json({ success: true });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// ==========================================
// 12. ADMIN API: KÍCH HOẠT BẢO HÀNH (NỘI BỘ ERP)
// ==========================================
router.post('/', async (req, res) => {
    try {
        const { serial_number, sku, customer_name, customer_phone, customer_address, warranty_months } = req.body;
        const months = parseInt(warranty_months, 10) || 60;
        
        const result = await pool.query(
            `INSERT INTO warranties (
                serial_number, sku, customer_name, customer_phone, customer_address, 
                warranty_months, activated_at, expiry_date, status
             ) VALUES (
                $1, $2, $3, $4, $5, 
                $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + ($6 || ' months')::interval, 'ACTIVE'
             ) RETURNING *`,
            [serial_number.trim().toUpperCase(), sku, customer_name || 'Khách lẻ', customer_phone || '', customer_address || '', months]
        );
        res.json({ success: true, warranty: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') return res.status(400).json({ success: false, error: 'Mã Serial này đã được kích hoạt!' });
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;