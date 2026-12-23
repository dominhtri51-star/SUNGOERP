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

// Đảm bảo các cột bổ sung cho phiếu tạo nhanh & Trung tâm xử lý bảo hành kỹ thuật
let quickClaimColsReady = null;
function ensureQuickClaimCols() {
    if (!quickClaimColsReady) {
        quickClaimColsReady = (async () => {
            const alters = [
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS custom_product_name TEXT DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(150) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS product_id INTEGER`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS sku VARCHAR(120) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS brand VARCHAR(120) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT 1`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS assigned_to_id INTEGER`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS assigned_to_name VARCHAR(150) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS resolution_type VARCHAR(60) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS root_cause VARCHAR(120) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS repair_cost NUMERIC DEFAULT 0`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS received_at TIMESTAMP`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS activity_log JSONB DEFAULT '[]'::jsonb`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS receive_images JSONB DEFAULT '[]'::jsonb`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS after_images JSONB DEFAULT '[]'::jsonb`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS storage_bin VARCHAR(100) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS received_accessories TEXT DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS return_serial VARCHAR(120) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS received_by_name VARCHAR(150) DEFAULT ''`,
                `ALTER TABLE warranty_issues ADD COLUMN IF NOT EXISTS returned_at TIMESTAMP`
            ];
            for (const sql of alters) {
                await pool.query(sql).catch(() => {});
            }
        })().catch(() => { quickClaimColsReady = null; });
    }
    return quickClaimColsReady;
}

// Helper phân loại nhóm thiết bị chính vs phụ kiện/vật tư tiêu hao (tránh dây/kẹp/MC4 làm loãng tỷ lệ lỗi máy)
const DEVICE_GROUP_LABELS = {
    inverter: 'Biến Tần / Inverter',
    battery: 'Pin Lưu Trữ',
    pump: 'Bơm Năng Lượng',
    panel: 'Tấm Pin Solar',
    other_device: 'Thiết Bị Khác',
    accessory: 'Phụ Kiện & Vật Tư'
};

function classifyDeviceGroup(productName, category) {
    const name = String(productName || '').toLowerCase();
    const cat = String(category || '').toLowerCase();

    // 1. Luôn kiểm tra từ khóa phụ kiện / vật tư tiêu hao trên tên sản phẩm TRƯỚC
    const isAccessoryName = /\b(dây\s*dc|dây\s*ac|dây\s*điện|cáp\s*dc|cáp\s*nguồn|cáp\s*solar|kẹp\s*giữa|kẹp\s*biên|kẹp\s*móc|kẹp\s*thoát|bát\s*z|chân\s*l|thanh\s*rail|mini\s*rail|khung\s*ray|jack\s*mc4|\bmc4\b|móc\s*u|cùm\s|bulong|ốc\s*vít|cọc\s*tiếp\s*địa|aptomat|\bmcb\b|\bmccb\b|\bspd\b|chống\s*sét|cầu\s*dao|cầu\s*chì|\bats\b|đồng\s*hồ\s*đo|biến\s*dòng|\bct\s*ngoài\b|vỏ\s*tủ|tủ\s*điện|đầu\s*cốt|ống\s*luồn|nẹp\s|băng\s*keo|thanh\s*cái|phụ\s*kiện|giá\s*đỡ|chân\s*đỡ)\b/i.test(name);
    const hasCoreMachineWord = /(biến\s*tần|inverter|hybrid|off[\s-]?grid|hòa\s*lưới|bám\s*tải|bơm\s|pump|tấm\s*pin|solar\s*panel|pin\s*lưu\s*trữ|lithium|lifepo4|ắc\s*quy)/i.test(name);
    if (isAccessoryName && !hasCoreMachineWord) {
        return 'accessory';
    }

    // 2. Phân loại nhóm thiết bị chính dựa vào tên sản phẩm trước, sau đó mới tới category
    if (/(biến\s*tần|inverter|hybrid|off[\s-]?grid|hòa\s*lưới|bám\s*tải|\bvfd\b)/i.test(name)) return 'inverter';
    if (/(bơm\s|máy\s*bơm|\bpump\b|động\s*cơ\s*bơm)/i.test(name)) return 'pump';
    if (/(tấm\s*pin|solar\s*panel|\d{3}\s*wp\b|2\s*mặt\s*kính|hai\s*mặt\s*kính|n[\s-]?type|mono\s*\d)/i.test(name)) return 'panel';
    if (/(pin\s*lưu\s*trữ|lithium|lifepo4|pack\s*pin|cell\s*pin|ắc\s*quy|\bbattery\b|\bkwh\b|\bah\b.*\b(24v|48v|51\.2v|12v)\b)/i.test(name)) return 'battery';

    // 3. Fallback theo category
    if (/(kẹp|bát\s*chữ|khung\s*ray|jack\s*mc4|cáp\s*nguồn|dây\s*điện|aptomat|chống\s*sét|chuyển\s*nguồn|đồng\s*hồ|cùm|linh\s*kiện\s*&\s*phụ\s*kiện)/i.test(cat)) return 'accessory';
    if (/(biến\s*tần|inverter)/i.test(cat)) return 'inverter';
    if (/(bơm|động\s*cơ)/i.test(cat)) return 'pump';
    if (/(tấm\s*pin|jinko|longi|astronergy|canadian|rapd|lc\s*solar)/i.test(cat)) return 'panel';
    if (/(pin\s*lưu\s*trữ|lithium|cell\s*pin)/i.test(cat)) return 'battery';

    return 'other_device';
}

const KNOWN_BRANDS = [
    'Deye', 'Senergy', 'Luxpower', 'Growatt', 'Solis', 'GoodWe', 'Sungrow', 'Huawei',
    'Chisage', 'Apess', 'Anern', 'Zeno', 'Voltique', 'Jinko', 'Longi', 'Astronergy',
    'Canadian', 'RAPD', 'LC Solar', 'EBOX', 'Gigabox', 'Narada', 'Dyness', 'Pylontech',
    'Cergy', 'GG Power', 'Sunpeace', 'Sungo', 'Invt', 'Veichi', 'Fronius', 'SMA'
];

function extractBrand(brand, category, productName) {
    const cleanBrand = String(brand || '').trim();
    if (cleanBrand) return cleanBrand;
    const hay = `${productName || ''} ${category || ''}`.toLowerCase();
    for (const b of KNOWN_BRANDS) {
        if (hay.includes(b.toLowerCase())) return b;
    }
    return 'Khác';
}

// ==========================================
// 5.9 ANALYTICS API: TỔNG QUAN XỬ LÝ BẢO HÀNH & TỶ LỆ LỖI / BÁN RA
// ==========================================
router.get('/analytics/overview', async (req, res) => {
    try {
        await ensureQuickClaimCols();
        const range = String(req.query.range || 'all').toLowerCase();
        const deviceScope = String(req.query.device_scope || 'main').toLowerCase();

        const rangeDaysMap = { '30d': 30, '90d': 90, '180d': 180, '365d': 365 };
        const rangeDays = rangeDaysMap[range] || null;
        const sinceDate = rangeDays ? new Date(Date.now() - rangeDays * 24 * 60 * 60 * 1000) : null;

        const [
            issuesRes,
            soldRes,
            warrantiesCountRes,
            techsRes,
            returnsRes
        ] = await Promise.all([
            pool.query(`
                SELECT i.*,
                       COALESCE(i.product_id, w.product_id, p_direct.id, p_sku.id) AS resolved_product_id,
                       COALESCE(NULLIF(i.sku, ''), NULLIF(w.sku, ''), p_direct.sku, p_sku.sku, '') AS resolved_sku,
                       COALESCE(NULLIF(i.custom_product_name, ''), NULLIF(w.custom_product_name, ''), p_direct.product_name, p_sku.product_name, 'Thiết Bị Năng Lượng') AS resolved_product_name,
                       COALESCE(NULLIF(i.brand, ''), p_direct.brand, p_sku.brand, '') AS resolved_brand,
                       COALESCE(p_direct.category, p_sku.category, '') AS resolved_category,
                       COALESCE(p_direct.image_url, p_sku.image_url, '') AS resolved_image_url,
                       w.activated_at, w.warranty_months
                FROM warranty_issues i
                LEFT JOIN warranties w ON LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))
                LEFT JOIN products p_direct ON p_direct.id = COALESCE(i.product_id, w.product_id)
                LEFT JOIN products p_sku ON (p_direct.id IS NULL AND NULLIF(COALESCE(NULLIF(i.sku,''), w.sku), '') IS NOT NULL AND LOWER(p_sku.sku) = LOWER(COALESCE(NULLIF(i.sku,''), w.sku)))
                ORDER BY i.created_at DESC
            `),
            pool.query(`
                SELECT oi.product_id,
                       COALESCE(NULLIF(p.sku, ''), NULLIF(oi.sku, ''), '') AS sku,
                       COALESCE(NULLIF(p.product_name, ''), NULLIF(oi.product_name, ''), 'Sản phẩm') AS product_name,
                       COALESCE(p.brand, '') AS brand,
                       COALESCE(p.category, '') AS category,
                       COALESCE(p.image_url, '') AS image_url,
                       TO_CHAR(o.created_at, 'YYYY-MM') AS ym,
                       SUM(COALESCE(oi.quantity, 0)) AS sold_qty
                FROM order_items oi
                JOIN orders o ON oi.order_id = o.id
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE COALESCE(o.status, '') NOT IN ('CANCELLED', 'RETURNED')
                  ${sinceDate ? `AND o.created_at >= $1` : ''}
                GROUP BY oi.product_id, COALESCE(NULLIF(p.sku, ''), NULLIF(oi.sku, ''), ''), COALESCE(NULLIF(p.product_name, ''), NULLIF(oi.product_name, ''), 'Sản phẩm'), COALESCE(p.brand, ''), COALESCE(p.category, ''), COALESCE(p.image_url, ''), TO_CHAR(o.created_at, 'YYYY-MM')
            `, sinceDate ? [sinceDate] : []),
            pool.query(`SELECT COUNT(*)::int AS cnt FROM warranties WHERE COALESCE(status, 'ACTIVE') <> 'NO_WARRANTY'`).catch(() => ({ rows: [{ cnt: 0 }] })),
            pool.query(`
                SELECT id, username, full_name, role
                FROM users
                WHERE COALESCE(status, 'ACTIVE') <> 'INACTIVE'
                  AND UPPER(COALESCE(role, '')) IN ('KY_THUAT', 'TECH', 'BAO_HANH', 'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'SALE_ADMIN')
                ORDER BY CASE WHEN UPPER(COALESCE(role,'')) IN ('KY_THUAT','TECH','BAO_HANH') THEN 0 ELSE 1 END, full_name ASC
            `).catch(() => ({ rows: [] })),
            pool.query(`
                SELECT r.id, r.order_code, r.customer_name, r.customer_phone, r.reason, r.status, r.created_at,
                       COALESCE((
                           SELECT json_agg(json_build_object(
                               'product_id', ri.product_id,
                               'product_name', ri.product_name,
                               'return_qty', ri.return_qty,
                               'defect_qty', ri.defect_qty,
                               'qc_status', ri.qc_status
                           ))
                           FROM return_items ri
                           WHERE ri.return_id = r.id
                       ), '[]'::json) AS items
                FROM return_orders r
                WHERE COALESCE(r.status, 'PENDING_QC') <> 'COMPLETED'
                ORDER BY r.created_at DESC
                LIMIT 20
            `).catch((e) => { console.warn('[Warranty] pending_returns warn:', e.message); return { rows: [] }; })
        ]);

        const nowMs = Date.now();
        const OVERDUE_MS = 3 * 24 * 60 * 60 * 1000;

        // Hàm khớp scope lọc nhóm thiết bị
        const matchScope = (groupKey) => {
            if (deviceScope === 'all') return true;
            if (deviceScope === 'main') return groupKey !== 'accessory';
            return groupKey === deviceScope;
        };

        // 1. Gom sản phẩm bán ra theo product_key & tháng
        const productMap = new Map();
        const groupMap = new Map();
        const brandMap = new Map();
        const monthlyMap = new Map();

        const ensureGroup = (gk) => {
            if (!groupMap.has(gk)) {
                groupMap.set(gk, {
                    key: gk,
                    label: DEVICE_GROUP_LABELS[gk] || 'Thiết Bị Khác',
                    sold_qty: 0,
                    warranty_qty: 0,
                    open_qty: 0,
                    completed_qty: 0
                });
            }
            return groupMap.get(gk);
        };

        const ensureBrand = (br) => {
            const key = br || 'Khác';
            if (!brandMap.has(key)) {
                brandMap.set(key, { brand: key, sold_qty: 0, warranty_qty: 0, open_qty: 0 });
            }
            return brandMap.get(key);
        };

        const ensureMonth = (ym) => {
            if (!ym) return null;
            if (!monthlyMap.has(ym)) {
                const [y, m] = ym.split('-');
                monthlyMap.set(ym, { month: ym, label: `T${parseInt(m, 10)}/${String(y).slice(-2)}`, sold_qty: 0, warranty_qty: 0 });
            }
            return monthlyMap.get(ym);
        };

        // Khởi tạo sẵn 6 tháng gần nhất (hoặc 12 tháng nếu chọn 1 năm / tất cả) để biểu đồ không bị gãy trục thời gian
        const monthsCount = (range === '30d' || range === '90d') ? 6 : 12;
        const baseNow = new Date();
        for (let i = monthsCount - 1; i >= 0; i--) {
            const d = new Date(baseNow.getFullYear(), baseNow.getMonth() - i, 1);
            const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            ensureMonth(ym);
        }

        const makeProdKey = (pid, sku, name) => {
            if (pid) return `pid:${pid}`;
            if (sku) return `sku:${String(sku).trim().toLowerCase()}`;
            return `name:${String(name || 'khac').trim().toLowerCase()}`;
        };

        let totalSoldPeriod = 0;
        let totalSoldAll = 0;

        for (const r of soldRes.rows) {
            const qty = Math.max(0, Number(r.sold_qty || 0));
            if (qty <= 0) continue;
            const gKey = classifyDeviceGroup(r.product_name, r.category);
            const br = extractBrand(r.brand, r.category, r.product_name);
            totalSoldAll += qty;

            const gObj = ensureGroup(gKey);
            gObj.sold_qty += qty;

            if (!matchScope(gKey)) continue;

            totalSoldPeriod += qty;
            ensureBrand(br).sold_qty += qty;
            const mObj = ensureMonth(r.ym);
            if (mObj) mObj.sold_qty += qty;

            const pKey = makeProdKey(r.product_id, r.sku, r.product_name);
            if (!productMap.has(pKey)) {
                productMap.set(pKey, {
                    key: pKey,
                    product_id: r.product_id || null,
                    sku: r.sku || '',
                    product_name: r.product_name || 'Thiết bị',
                    brand: br,
                    category: r.category || '',
                    device_group: gKey,
                    device_group_label: DEVICE_GROUP_LABELS[gKey] || 'Thiết Bị Khác',
                    image_url: r.image_url || '',
                    sold_qty: 0,
                    warranty_qty: 0,
                    open_qty: 0,
                    completed_qty: 0,
                    error_codes: {},
                    last_claim_at: null
                });
            }
            productMap.get(pKey).sold_qty += qty;
        }

        // 2. Tổng hợp toàn bộ phiếu bảo hành (Backlog hiện tại = toàn bộ phiếu chưa xong; tỷ lệ lỗi = theo kỳ lọc)
        const byStatus = {
            'Đang tiếp nhận': 0,
            'Chờ linh kiện': 0,
            'Đang sửa chữa': 0,
            'Đã hoàn thành': 0
        };
        let backlogTickets = 0;
        let backlogUnits = 0;
        let urgentOpen = 0;
        let overdueOpen = 0;
        let totalClaimsPeriod = 0;
        let totalClaimUnitsPeriod = 0;
        let totalRepairCost = 0;
        let resolvedHoursSum = 0;
        let resolvedCountForAvg = 0;

        const rootCauseMap = new Map();
        const errorCodeMap = new Map();
        const resolutionMap = new Map();
        const techStatsMap = new Map();

        // Pre-seed kỹ thuật viên chính để kể cả KTV chưa có phiếu vẫn hiện trong bảng hiệu suất
        for (const t of techsRes.rows) {
            if (['KY_THUAT', 'TECH', 'BAO_HANH'].includes(String(t.role || '').toUpperCase())) {
                techStatsMap.set(String(t.full_name || t.username), {
                    id: t.id,
                    name: t.full_name || t.username,
                    role: t.role,
                    open_count: 0,
                    waiting_parts_count: 0,
                    in_progress_count: 0,
                    completed_count: 0,
                    hours_sum: 0,
                    hours_cnt: 0
                });
            }
        }

        for (const issue of issuesRes.rows) {
            const st = issue.status || 'Đang tiếp nhận';
            const units = Math.max(1, parseInt(issue.quantity, 10) || 1);
            const createdMs = issue.created_at ? new Date(issue.created_at).getTime() : nowMs;
            const isCompleted = st === 'Đã hoàn thành';
            const isOpen = !isCompleted;
            const isOverdue = isOpen && (nowMs - createdMs > OVERDUE_MS);
            const gKey = classifyDeviceGroup(issue.resolved_product_name, issue.resolved_category);
            const br = extractBrand(issue.resolved_brand, issue.resolved_category, issue.resolved_product_name);

            // Backlog thực tế hiện tại (luôn tính trên tất cả phiếu đang mở bất kể ngày tạo)
            if (isOpen) {
                backlogTickets += 1;
                backlogUnits += units;
                if (issue.priority === 'KHAN_CAP') urgentOpen += 1;
                if (isOverdue) overdueOpen += 1;
            }

            // Kiểm tra kỳ lọc cho các chỉ số thống kê tỷ lệ
            const inPeriod = !sinceDate || createdMs >= sinceDate.getTime();
            if (!inPeriod) continue;

            byStatus[st] = (byStatus[st] || 0) + 1;
            totalRepairCost += Number(issue.repair_cost || 0);

            if (isCompleted) {
                const doneMs = issue.completed_at
                    ? new Date(issue.completed_at).getTime()
                    : (issue.updated_at ? new Date(issue.updated_at).getTime() : nowMs);
                const hrs = Math.max(0.5, (doneMs - createdMs) / (1000 * 60 * 60));
                resolvedHoursSum += hrs;
                resolvedCountForAvg += 1;
            }

            // Phân bổ nguyên nhân / mã lỗi / phương án
            const rc = String(issue.root_cause || '').trim() || 'CHUA_PHAN_LOAI';
            rootCauseMap.set(rc, (rootCauseMap.get(rc) || 0) + units);

            const ec = String(issue.error_code || '').trim().toUpperCase();
            if (ec) errorCodeMap.set(ec, (errorCodeMap.get(ec) || 0) + units);

            const resType = String(issue.resolution_type || '').trim() || (isCompleted ? 'SUA_CHUA' : 'DANG_XU_LY');
            resolutionMap.set(resType, (resolutionMap.get(resType) || 0) + units);

            // Hiệu suất KTV
            const techName = String(issue.assigned_to_name || '').trim() || 'Chưa phân công';
            if (!techStatsMap.has(techName)) {
                techStatsMap.set(techName, {
                    id: issue.assigned_to_id || null,
                    name: techName,
                    role: '',
                    open_count: 0,
                    waiting_parts_count: 0,
                    in_progress_count: 0,
                    completed_count: 0,
                    hours_sum: 0,
                    hours_cnt: 0
                });
            }
            const ts = techStatsMap.get(techName);
            if (isCompleted) {
                ts.completed_count += 1;
                const doneMs = issue.completed_at ? new Date(issue.completed_at).getTime() : (issue.updated_at ? new Date(issue.updated_at).getTime() : nowMs);
                ts.hours_sum += Math.max(0.5, (doneMs - createdMs) / (1000 * 60 * 60));
                ts.hours_cnt += 1;
            } else {
                ts.open_count += 1;
                if (st === 'Chờ linh kiện') ts.waiting_parts_count += 1;
                if (st === 'Đang sửa chữa') ts.in_progress_count += 1;
            }

            // Luôn cập nhật groupMap
            const gObj = ensureGroup(gKey);
            gObj.warranty_qty += units;
            if (isOpen) gObj.open_qty += units;
            else gObj.completed_qty += units;

            if (!matchScope(gKey)) continue;

            totalClaimsPeriod += 1;
            totalClaimUnitsPeriod += units;

            const bObj = ensureBrand(br);
            bObj.warranty_qty += units;
            if (isOpen) bObj.open_qty += units;

            const dObj = new Date(createdMs);
            const ym = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}`;
            const mObj = ensureMonth(ym);
            if (mObj) mObj.warranty_qty += units;

            const pKey = makeProdKey(issue.resolved_product_id, issue.resolved_sku, issue.resolved_product_name);
            if (!productMap.has(pKey)) {
                productMap.set(pKey, {
                    key: pKey,
                    product_id: issue.resolved_product_id || null,
                    sku: issue.resolved_sku || '',
                    product_name: issue.resolved_product_name || 'Thiết bị',
                    brand: br,
                    category: issue.resolved_category || '',
                    device_group: gKey,
                    device_group_label: DEVICE_GROUP_LABELS[gKey] || 'Thiết Bị Khác',
                    image_url: issue.resolved_image_url || '',
                    sold_qty: 0,
                    warranty_qty: 0,
                    open_qty: 0,
                    completed_qty: 0,
                    error_codes: {},
                    last_claim_at: null
                });
            }
            const pObj = productMap.get(pKey);
            pObj.warranty_qty += units;
            if (isOpen) pObj.open_qty += units;
            else pObj.completed_qty += units;
            if (ec) pObj.error_codes[ec] = (pObj.error_codes[ec] || 0) + 1;
            if (!pObj.last_claim_at || createdMs > new Date(pObj.last_claim_at).getTime()) {
                pObj.last_claim_at = issue.created_at;
            }
        }

        const calcRate = (wQty, sQty) => {
            if (!wQty || wQty <= 0) return 0;
            if (!sQty || sQty <= 0) return null; // Có bảo hành nhưng chưa ghi nhận bán ra trong kỳ
            return Number(((wQty / sQty) * 100).toFixed(2));
        };

        const defectRatePct = totalSoldPeriod > 0
            ? Number(((totalClaimUnitsPeriod / totalSoldPeriod) * 100).toFixed(2))
            : 0;
        const healthLevel = defectRatePct >= 5 ? 'HIGH' : (defectRatePct >= 2 ? 'WARN' : 'GOOD');

        const monthlyTrend = Array.from(monthlyMap.values())
            .sort((a, b) => a.month.localeCompare(b.month))
            .slice(-monthsCount)
            .map(m => ({
                ...m,
                defect_rate_pct: m.sold_qty > 0 ? Number(((m.warranty_qty / m.sold_qty) * 100).toFixed(2)) : 0
            }));

        const byGroup = Array.from(groupMap.values())
            .map(g => ({
                ...g,
                defect_rate_pct: calcRate(g.warranty_qty, g.sold_qty) ?? 0
            }))
            .sort((a, b) => (b.warranty_qty - a.warranty_qty) || (b.sold_qty - a.sold_qty));

        const byProduct = Array.from(productMap.values())
            .map(p => {
                const topErrEntry = Object.entries(p.error_codes).sort((a, b) => b[1] - a[1])[0];
                return {
                    key: p.key,
                    product_id: p.product_id,
                    sku: p.sku,
                    product_name: p.product_name,
                    brand: p.brand,
                    category: p.category,
                    device_group: p.device_group,
                    device_group_label: p.device_group_label,
                    image_url: p.image_url,
                    sold_qty: Math.round(p.sold_qty * 100) / 100,
                    warranty_qty: p.warranty_qty,
                    open_qty: p.open_qty,
                    completed_qty: p.completed_qty,
                    defect_rate_pct: calcRate(p.warranty_qty, p.sold_qty),
                    top_error_code: topErrEntry ? topErrEntry[0] : '',
                    last_claim_at: p.last_claim_at
                };
            })
            .sort((a, b) => {
                if ((b.warranty_qty > 0) !== (a.warranty_qty > 0)) return b.warranty_qty > 0 ? 1 : -1;
                const rA = a.defect_rate_pct ?? 999;
                const rB = b.defect_rate_pct ?? 999;
                if (b.warranty_qty > 0 && a.warranty_qty > 0 && rB !== rA) return rB - rA;
                return b.sold_qty - a.sold_qty;
            })
            .slice(0, 120);

        const byBrand = Array.from(brandMap.values())
            .filter(b => b.sold_qty > 0 || b.warranty_qty > 0)
            .map(b => ({
                ...b,
                sold_qty: Math.round(b.sold_qty * 100) / 100,
                defect_rate_pct: calcRate(b.warranty_qty, b.sold_qty) ?? 0
            }))
            .sort((a, b) => (b.warranty_qty - a.warranty_qty) || (b.sold_qty - a.sold_qty))
            .slice(0, 20);

        const byRootCause = Array.from(rootCauseMap.entries())
            .map(([code, count]) => ({ code, count }))
            .sort((a, b) => b.count - a.count);

        const byErrorCode = Array.from(errorCodeMap.entries())
            .map(([code, count]) => ({ code, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 10);

        const byResolution = Array.from(resolutionMap.entries())
            .map(([code, count]) => ({ code, count }))
            .sort((a, b) => b.count - a.count);

        const byTechnician = Array.from(techStatsMap.values())
            .map(t => ({
                id: t.id,
                name: t.name,
                role: t.role,
                open_count: t.open_count,
                waiting_parts_count: t.waiting_parts_count,
                in_progress_count: t.in_progress_count,
                completed_count: t.completed_count,
                avg_hours: t.hours_cnt > 0 ? Number((t.hours_sum / t.hours_cnt).toFixed(1)) : null
            }))
            .sort((a, b) => (b.open_count - a.open_count) || (b.completed_count - a.completed_count));

        const pendingReturns = returnsRes.rows || [];
        const pendingReturnUnits = pendingReturns.reduce((acc, r) => {
            const items = Array.isArray(r.items) ? r.items : [];
            return acc + items.reduce((s, it) => s + Number(it.return_qty || 0), 0);
        }, 0);

        const totalPeriodTickets = Object.values(byStatus).reduce((s, n) => s + n, 0);
        const completionRatePct = totalPeriodTickets > 0
            ? Math.round(((byStatus['Đã hoàn thành'] || 0) / totalPeriodTickets) * 100)
            : 0;

        res.json({
            success: true,
            filters: { range, device_scope: deviceScope },
            summary: {
                backlog_tickets: backlogTickets,
                backlog_units: backlogUnits,
                urgent_open: urgentOpen,
                overdue_open: overdueOpen,
                by_status: byStatus,
                total_claims_period: totalClaimsPeriod,
                total_claim_units_period: totalClaimUnitsPeriod,
                total_sold_period: Math.round(totalSoldPeriod * 100) / 100,
                total_sold_all: Math.round(totalSoldAll * 100) / 100,
                defect_rate_pct: defectRatePct,
                health_level: healthLevel,
                avg_resolution_hours: resolvedCountForAvg > 0 ? Number((resolvedHoursSum / resolvedCountForAvg).toFixed(1)) : null,
                completion_rate_pct: completionRatePct,
                total_repair_cost: totalRepairCost,
                active_warranties_count: warrantiesCountRes.rows[0]?.cnt || 0,
                pending_returns_count: pendingReturns.length,
                pending_return_units: pendingReturnUnits
            },
            monthly_trend: monthlyTrend,
            by_group: byGroup,
            by_product: byProduct,
            by_brand: byBrand,
            by_root_cause: byRootCause,
            by_error_code: byErrorCode,
            by_resolution: byResolution,
            by_technician: byTechnician,
            technicians: techsRes.rows || [],
            pending_returns: pendingReturns
        });
    } catch (err) {
        console.error('[Warranty] GET /analytics/overview error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 6. ADMIN API: TẤT CẢ PHIẾU YÊU CẦU BẢO HÀNH (CLAIMS / TICKETS)
// ==========================================
router.get('/claims/all', async (req, res) => {
    try {
        await ensureQuickClaimCols();
        const { status, priority, search, assigned_to_id, product_id, overdue } = req.query;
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

        if (assigned_to_id && assigned_to_id !== 'all') {
            if (assigned_to_id === 'unassigned') {
                conditions.push(`(i.assigned_to_id IS NULL AND COALESCE(i.assigned_to_name, '') = '')`);
            } else {
                params.push(parseInt(assigned_to_id, 10));
                conditions.push(`i.assigned_to_id = $${params.length}`);
            }
        }

        if (product_id && product_id !== 'all') {
            params.push(parseInt(product_id, 10));
            conditions.push(`COALESCE(i.product_id, w.product_id) = $${params.length}`);
        }

        if (overdue === '1' || overdue === 'true') {
            conditions.push(`i.status <> 'Đã hoàn thành' AND i.created_at < (CURRENT_TIMESTAMP - INTERVAL '3 days')`);
        }

        if (search) {
            params.push(`%${search.trim().toLowerCase()}%`);
            conditions.push(`(
                LOWER(COALESCE(i.request_code, '')) LIKE $${params.length} OR 
                LOWER(COALESCE(i.serial_number, '')) LIKE $${params.length} OR 
                LOWER(COALESCE(i.customer_name, '')) LIKE $${params.length} OR 
                LOWER(COALESCE(i.customer_phone, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.custom_product_name, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.sku, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.error_code, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.assigned_to_name, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.storage_bin, '')) LIKE $${params.length} OR
                LOWER(COALESCE(i.return_serial, '')) LIKE $${params.length}
            )`);
        }

        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const result = await pool.query(`
            SELECT i.*,
                   COALESCE(i.product_id, w.product_id, p_direct.id, p_sku.id) AS resolved_product_id,
                   COALESCE(NULLIF(i.custom_product_name, ''), NULLIF(w.custom_product_name, ''), p_direct.product_name, p_sku.product_name, 'Thiết Bị Năng Lượng') AS product_name,
                   COALESCE(NULLIF(i.sku, ''), NULLIF(w.sku, ''), p_direct.sku, p_sku.sku, '') AS sku,
                   COALESCE(NULLIF(i.brand, ''), p_direct.brand, p_sku.brand, '') AS resolved_brand,
                   COALESCE(p_direct.category, p_sku.category, '') AS category,
                   COALESCE(p_direct.image_url, p_sku.image_url, '') AS image_url,
                   w.activated_at, w.warranty_months
            FROM warranty_issues i
            LEFT JOIN warranties w ON LOWER(TRIM(i.serial_number)) = LOWER(TRIM(w.serial_number))
            LEFT JOIN products p_direct ON p_direct.id = COALESCE(i.product_id, w.product_id)
            LEFT JOIN products p_sku ON (p_direct.id IS NULL AND NULLIF(COALESCE(NULLIF(i.sku,''), w.sku), '') IS NOT NULL AND LOWER(p_sku.sku) = LOWER(COALESCE(NULLIF(i.sku,''), w.sku)))
            ${whereSql}
            ORDER BY CASE WHEN i.status = 'Đã hoàn thành' THEN 1 ELSE 0 END ASC,
                     CASE WHEN i.priority = 'KHAN_CAP' THEN 0 ELSE 1 END ASC,
                     i.created_at DESC
        `, params);

        const parseImgArr = (v) => {
            if (Array.isArray(v)) return v.filter(Boolean);
            if (typeof v === 'string' && v.trim()) {
                try { const a = JSON.parse(v); return Array.isArray(a) ? a.filter(Boolean) : []; } catch (e) { return []; }
            }
            return [];
        };

        const nowMs = Date.now();
        const rows = result.rows.map(r => {
            const createdMs = r.created_at ? new Date(r.created_at).getTime() : nowMs;
            const endMs = (r.status === 'Đã hoàn thành' && (r.completed_at || r.updated_at))
                ? new Date(r.completed_at || r.updated_at).getTime()
                : nowMs;
            const daysOpen = Math.max(0, Math.floor((endMs - createdMs) / (1000 * 60 * 60 * 24)));
            const isOverdue = r.status !== 'Đã hoàn thành' && (nowMs - createdMs > 3 * 24 * 60 * 60 * 1000);
            const gKey = classifyDeviceGroup(r.product_name, r.category);
            const imgs = parseImgArr(r.images);
            const recvImgs = parseImgArr(r.receive_images);
            const afterImgs = parseImgArr(r.after_images);
            return {
                ...r,
                images: imgs,
                receive_images: recvImgs,
                after_images: afterImgs,
                product_id: r.resolved_product_id || r.product_id || null,
                brand: extractBrand(r.resolved_brand, r.category, r.product_name),
                device_group: gKey,
                device_group_label: DEVICE_GROUP_LABELS[gKey] || 'Thiết Bị Khác',
                quantity: Math.max(1, parseInt(r.quantity, 10) || 1),
                days_open: daysOpen,
                is_overdue: isOverdue
            };
        });

        res.json({ success: true, count: rows.length, data: rows });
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
            product_id,
            sku,
            brand,
            product_name,
            quantity,
            customer_name,
            customer_phone,
            customer_address,
            detail,
            error_code,
            issue_type,
            priority,
            service_type,
            status,
            assigned_to_id,
            assigned_to_name,
            root_cause,
            resolution_type,
            repair_cost,
            technician_notes,
            images,
            receive_images,
            after_images,
            storage_bin,
            received_accessories,
            return_serial
        } = req.body || {};

        const cleanName = String(customer_name || '').trim();
        const cleanPhone = String(customer_phone || '').trim();
        const cleanDetail = String(detail || '').trim();
        let cleanProduct = String(product_name || '').trim();
        let cleanSku = String(sku || '').trim();
        let cleanBrand = String(brand || '').trim();
        let resolvedPid = parseInt(product_id, 10) || null;
        let cleanSerial = String(serial_number || '').trim().toUpperCase();

        if (!cleanName) return res.status(400).json({ success: false, error: 'Vui lòng nhập tên khách hàng!' });
        if (!cleanPhone) return res.status(400).json({ success: false, error: 'Vui lòng nhập số điện thoại khách hàng!' });
        if (!cleanDetail) return res.status(400).json({ success: false, error: 'Vui lòng nhập mô tả lỗi / sự cố!' });
        if (!cleanSerial) {
            cleanSerial = `NO-SN-${Date.now().toString().slice(-6)}`;
        }

        // Tự động liên kết product_id / sku nếu chọn sản phẩm hoặc tên khớp sản phẩm trong hệ thống
        if (resolvedPid) {
            const pRes = await pool.query(`SELECT id, sku, product_name, brand FROM products WHERE id = $1 LIMIT 1`, [resolvedPid]).catch(() => ({ rows: [] }));
            if (pRes.rows[0]) {
                if (!cleanProduct) cleanProduct = pRes.rows[0].product_name || '';
                if (!cleanSku) cleanSku = pRes.rows[0].sku || '';
                if (!cleanBrand) cleanBrand = pRes.rows[0].brand || '';
            }
        } else if (cleanSku || cleanProduct) {
            const pRes = await pool.query(
                `SELECT id, sku, product_name, brand FROM products WHERE (NULLIF($1,'') IS NOT NULL AND LOWER(sku) = LOWER($1)) OR (NULLIF($2,'') IS NOT NULL AND LOWER(product_name) = LOWER($2)) LIMIT 1`,
                [cleanSku, cleanProduct]
            ).catch(() => ({ rows: [] }));
            if (pRes.rows[0]) {
                resolvedPid = pRes.rows[0].id;
                if (!cleanSku) cleanSku = pRes.rows[0].sku || '';
                if (!cleanBrand) cleanBrand = pRes.rows[0].brand || '';
            }
        }

        const staffName = (req.user && (req.user.full_name || req.user.username)) || 'Nhân viên';
        const randomNum = Math.floor(100000 + Math.random() * 900000);
        const currentYear = new Date().getFullYear();
        const requestCode = `BH-${currentYear}-${randomNum}`;
        const imageJson = Array.isArray(images) ? JSON.stringify(images.filter(Boolean)) : JSON.stringify([]);
        const recvImgArr = Array.isArray(receive_images) ? receive_images.filter(Boolean) : [];
        const afterImgArr = Array.isArray(after_images) ? after_images.filter(Boolean) : [];
        const recvImgJson = JSON.stringify(recvImgArr);
        const afterImgJson = JSON.stringify(afterImgArr);
        const cleanBin = String(storage_bin || '').trim();
        const cleanAcc = String(received_accessories || '').trim();
        const cleanRetSn = String(return_serial || '').trim().toUpperCase();
        const allowedStatuses = new Set(['Đang tiếp nhận', 'Chờ linh kiện', 'Đang sửa chữa', 'Đã hoàn thành']);
        const finalStatus = allowedStatuses.has(status) ? status : 'Đang tiếp nhận';
        const finalTechNote = String(technician_notes || '').trim() || `Nhân viên ${staffName} tạo phiếu bảo hành thay khách`;
        const finalQty = Math.max(1, parseInt(quantity, 10) || 1);
        const finalAssignedId = parseInt(assigned_to_id, 10) || null;
        const finalAssignedName = String(assigned_to_name || '').trim();
        const finalCost = Math.max(0, Number(repair_cost) || 0);
        const initNotes = [];
        if (finalAssignedName) initNotes.push(`Phân công: ${finalAssignedName}`);
        if (cleanBin) initNotes.push(`Vị trí kệ: ${cleanBin}`);
        if (recvImgArr.length) initNotes.push(`Ảnh tiếp nhận: ${recvImgArr.length} ảnh`);
        if (afterImgArr.length) initNotes.push(`Ảnh sau BH: ${afterImgArr.length} ảnh`);
        const initialLog = JSON.stringify([{
            at: new Date().toISOString(),
            by: staffName,
            action: `Tạo phiếu (${finalStatus})`,
            note: initNotes.length ? initNotes.join(' · ') : finalTechNote
        }]);

        const completedAtVal = finalStatus === 'Đã hoàn thành' ? new Date() : null;
        const returnedAtVal = (afterImgArr.length > 0 || finalStatus === 'Đã hoàn thành') ? new Date() : null;

        const result = await pool.query(`
            INSERT INTO warranty_issues (
                serial_number, request_code, customer_name, customer_phone, customer_address,
                product_id, sku, brand, custom_product_name, quantity, created_by_name,
                assigned_to_id, assigned_to_name, root_cause, resolution_type, repair_cost,
                detail, error_code, issue_type, priority, service_type, images,
                receive_images, after_images, storage_bin, received_accessories, return_serial, received_by_name,
                status, technician_notes, activity_log,
                received_at, completed_at, returned_at, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10, $11,
                $12, $13, $14, $15, $16,
                $17, $18, $19, $20, $21, $22::jsonb,
                $23::jsonb, $24::jsonb, $25, $26, $27, $28,
                $29, $30, $31::jsonb,
                CURRENT_TIMESTAMP, $32, $33,
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            ) RETURNING *
        `, [
            cleanSerial,
            requestCode,
            cleanName,
            cleanPhone,
            String(customer_address || '').trim(),
            resolvedPid,
            cleanSku,
            cleanBrand,
            cleanProduct,
            finalQty,
            staffName,
            finalAssignedId,
            finalAssignedName,
            String(root_cause || '').trim(),
            String(resolution_type || '').trim(),
            finalCost,
            cleanDetail,
            String(error_code || '').trim(),
            String(issue_type || 'Sự cố thiết bị').trim(),
            priority === 'KHAN_CAP' ? 'KHAN_CAP' : 'BINH_THUONG',
            service_type || 'GUI_TRUNG_TAM',
            imageJson,
            recvImgJson,
            afterImgJson,
            cleanBin,
            cleanAcc,
            cleanRetSn,
            recvImgArr.length > 0 ? staffName : '',
            finalStatus,
            finalTechNote,
            initialLog,
            completedAtVal,
            returnedAtVal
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
// 6.55 STAFF API: CẬP NHẬT WORKFLOW XỬ LÝ BẢO HÀNH KỸ THUẬT
// ==========================================
router.put('/claims/:id/workflow', async (req, res) => {
    try {
        await ensureQuickClaimCols();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID phiếu không hợp lệ!' });
        }

        const existingRes = await pool.query(`SELECT * FROM warranty_issues WHERE id = $1 LIMIT 1`, [id]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy phiếu bảo hành!' });
        }
        const cur = existingRes.rows[0];

        const {
            status,
            priority,
            service_type,
            assigned_to_id,
            assigned_to_name,
            resolution_type,
            root_cause,
            repair_cost,
            technician_notes,
            detail,
            error_code,
            product_id,
            sku,
            brand,
            custom_product_name,
            quantity,
            images,
            receive_images,
            after_images,
            storage_bin,
            received_accessories,
            return_serial,
            log_note
        } = req.body || {};

        const staffName = (req.user && (req.user.full_name || req.user.username)) || 'Kỹ thuật';
        const nextStatus = status !== undefined ? status : cur.status;
        const nextPriority = priority !== undefined ? priority : cur.priority;
        const nextService = service_type !== undefined ? service_type : cur.service_type;
        const nextAssignedId = assigned_to_id !== undefined ? (parseInt(assigned_to_id, 10) || null) : cur.assigned_to_id;
        const nextAssignedName = assigned_to_name !== undefined ? String(assigned_to_name || '').trim() : (cur.assigned_to_name || '');
        const nextResType = resolution_type !== undefined ? String(resolution_type || '').trim() : (cur.resolution_type || '');
        const nextRootCause = root_cause !== undefined ? String(root_cause || '').trim() : (cur.root_cause || '');
        const nextCost = repair_cost !== undefined ? Math.max(0, Number(repair_cost) || 0) : Number(cur.repair_cost || 0);
        const nextTechNotes = technician_notes !== undefined ? String(technician_notes || '') : (cur.technician_notes || '');
        const nextDetail = detail !== undefined ? String(detail || '') : (cur.detail || '');
        const nextErrorCode = error_code !== undefined ? String(error_code || '').trim() : (cur.error_code || '');
        const nextQty = quantity !== undefined ? Math.max(1, parseInt(quantity, 10) || 1) : Math.max(1, parseInt(cur.quantity, 10) || 1);

        let nextPid = product_id !== undefined ? (parseInt(product_id, 10) || null) : cur.product_id;
        let nextSku = sku !== undefined ? String(sku || '').trim() : (cur.sku || '');
        let nextBrand = brand !== undefined ? String(brand || '').trim() : (cur.brand || '');
        let nextProdName = custom_product_name !== undefined ? String(custom_product_name || '').trim() : (cur.custom_product_name || '');

        if (product_id !== undefined && nextPid) {
            const pRes = await pool.query(`SELECT id, sku, product_name, brand FROM products WHERE id = $1 LIMIT 1`, [nextPid]).catch(() => ({ rows: [] }));
            if (pRes.rows[0]) {
                nextSku = pRes.rows[0].sku || nextSku;
                nextBrand = pRes.rows[0].brand || nextBrand;
                if (!nextProdName || custom_product_name === undefined) nextProdName = pRes.rows[0].product_name || nextProdName;
            }
        }

        const toArr = (v) => {
            if (Array.isArray(v)) return v.filter(Boolean);
            if (typeof v === 'string' && v.trim()) {
                try { const p = JSON.parse(v); return Array.isArray(p) ? p.filter(Boolean) : []; } catch (e) { return []; }
            }
            return [];
        };

        const curRecvArr = toArr(cur.receive_images);
        const curAfterArr = toArr(cur.after_images);
        const nextImagesArr = images !== undefined ? toArr(images) : toArr(cur.images);
        const nextRecvArr = receive_images !== undefined ? toArr(receive_images) : curRecvArr;
        const nextAfterArr = after_images !== undefined ? toArr(after_images) : curAfterArr;

        const nextImages = JSON.stringify(nextImagesArr);
        const nextRecvImages = JSON.stringify(nextRecvArr);
        const nextAfterImages = JSON.stringify(nextAfterArr);
        const nextStorageBin = storage_bin !== undefined ? String(storage_bin || '').trim() : (cur.storage_bin || '');
        const nextAccessories = received_accessories !== undefined ? String(received_accessories || '').trim() : (cur.received_accessories || '');
        const nextReturnSerial = return_serial !== undefined ? String(return_serial || '').trim().toUpperCase() : (cur.return_serial || '');
        const nextReceivedBy = (receive_images !== undefined && nextRecvArr.length > 0 && !cur.received_by_name)
            ? staffName
            : (cur.received_by_name || '');

        // Ghi nhật ký thay đổi
        const changes = [];
        if (nextStatus !== cur.status) changes.push(`Trạng thái: ${cur.status || 'Mới'} → ${nextStatus}`);
        if (nextAssignedName !== (cur.assigned_to_name || '')) changes.push(`Phân công: ${nextAssignedName || 'Chưa phân công'}`);
        if (nextResType && nextResType !== (cur.resolution_type || '')) changes.push(`Phương án: ${nextResType}`);
        if (nextRootCause && nextRootCause !== (cur.root_cause || '')) changes.push(`Nguyên nhân: ${nextRootCause}`);
        if (nextStorageBin !== (cur.storage_bin || '')) changes.push(`📍 Vị trí kệ: ${nextStorageBin || '(xóa)'}`);
        if (nextReturnSerial !== (cur.return_serial || '')) changes.push(`🔄 Serial máy trả: ${nextReturnSerial || '(xóa)'}`);
        if (receive_images !== undefined && JSON.stringify(nextRecvArr) !== JSON.stringify(curRecvArr)) {
            changes.push(`📥 Cập nhật ảnh tiếp nhận (${nextRecvArr.length} ảnh)`);
        }
        if (after_images !== undefined && JSON.stringify(nextAfterArr) !== JSON.stringify(curAfterArr)) {
            changes.push(`✅ Cập nhật ảnh sau bảo hành (${nextAfterArr.length} ảnh)`);
        }
        if (log_note) changes.push(String(log_note).trim());

        let logArr = Array.isArray(cur.activity_log) ? cur.activity_log : [];
        if (typeof cur.activity_log === 'string') {
            try { logArr = JSON.parse(cur.activity_log) || []; } catch (e) { logArr = []; }
        }
        if (changes.length > 0 || (technician_notes !== undefined && nextTechNotes !== (cur.technician_notes || ''))) {
            logArr.unshift({
                at: new Date().toISOString(),
                by: staffName,
                action: changes.length > 0 ? changes.join(' · ') : 'Cập nhật ghi chú kỹ thuật',
                note: nextTechNotes ? nextTechNotes.slice(0, 220) : ''
            });
            logArr = logArr.slice(0, 40);
        }

        const completedAtSql = nextStatus === 'Đã hoàn thành'
            ? `COALESCE(completed_at, CURRENT_TIMESTAMP)`
            : `NULL`;
        const returnedAtSql = (nextAfterArr.length > 0 || nextStatus === 'Đã hoàn thành')
            ? `COALESCE(returned_at, CURRENT_TIMESTAMP)`
            : `returned_at`;

        const updateRes = await pool.query(`
            UPDATE warranty_issues
            SET status = $1,
                priority = $2,
                service_type = $3,
                assigned_to_id = $4,
                assigned_to_name = $5,
                resolution_type = $6,
                root_cause = $7,
                repair_cost = $8,
                technician_notes = $9,
                detail = $10,
                error_code = $11,
                product_id = $12,
                sku = $13,
                brand = $14,
                custom_product_name = $15,
                quantity = $16,
                images = $17::jsonb,
                receive_images = $18::jsonb,
                after_images = $19::jsonb,
                storage_bin = $20,
                received_accessories = $21,
                return_serial = $22,
                received_by_name = $23,
                activity_log = $24::jsonb,
                received_at = COALESCE(received_at, CURRENT_TIMESTAMP),
                completed_at = ${completedAtSql},
                returned_at = ${returnedAtSql},
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $25
            RETURNING *
        `, [
            nextStatus, nextPriority, nextService,
            nextAssignedId, nextAssignedName, nextResType, nextRootCause, nextCost,
            nextTechNotes, nextDetail, nextErrorCode,
            nextPid, nextSku, nextBrand, nextProdName, nextQty,
            nextImages, nextRecvImages, nextAfterImages,
            nextStorageBin, nextAccessories, nextReturnSerial, nextReceivedBy,
            JSON.stringify(logArr), id
        ]);

        res.json({ success: true, message: '✅ Đã cập nhật xử lý bảo hành!', data: updateRes.rows[0] });
    } catch (err) {
        console.error('[Warranty] PUT /claims/:id/workflow error:', err.message);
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