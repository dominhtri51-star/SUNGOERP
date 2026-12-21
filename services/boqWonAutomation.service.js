/**
 * SUNGO ERP — Tự động hóa toàn trình khi Báo Giá BOQ chuyển sang KHÁCH ĐÃ CHỐT (WON)
 *
 * 1. CRM: Tự tìm hoặc tạo mới Hồ sơ Khách hàng trong `customers`, gắn `quotations.customer_id`
 *    và ghi nhật ký lịch sử báo giá vào `customer_logs`.
 * 2. Đơn hàng & Doanh thu: Tự tạo Đơn hàng (`orders` + `order_items`) với giá vốn chuẩn theo
 *    cấp giá của chi nhánh (hoặc giá nhập gốc nếu ở Hội sở) để ghi nhận doanh thu vào báo cáo.
 * 3. Đặt vật tư Hội sở (Chi nhánh / Công ty con): Tự động sinh Đơn Mua Hàng (PO) từ nhà cung cấp
 *    Hội sở SUNGO + sinh Đơn Bán Hàng trạng thái `PROCESSING` bên Hội sở (idempotent 100%).
 * 4. Hồ sơ Dự án & Chỉ định thầu: Tự động tạo Hồ sơ Dự án trong `data/bidding_projects.json`
 *    gắn đầy đủ vật tư BOM, công suất kWp, doanh thu hợp đồng, mã BOQ/Đơn hàng và `company_code`
 *    để theo dõi và điều phối giao việc cho các đội thầu.
 */

const fs = require('fs');
const path = require('path');
const pool = require('../config/database');
const intercompanyOrderService = require('./intercompanyOrder.service');

const BIDDING_PROJECTS_FILE = path.join(__dirname, '../data/bidding_projects.json');

function normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '');
}

function readBiddingProjects() {
    try {
        if (!fs.existsSync(BIDDING_PROJECTS_FILE)) return [];
        const raw = JSON.parse(fs.readFileSync(BIDDING_PROJECTS_FILE, 'utf8') || '[]');
        return Array.isArray(raw) ? raw : [];
    } catch (_) {
        return [];
    }
}

function writeBiddingProjects(list) {
    const dir = path.dirname(BIDDING_PROJECTS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(BIDDING_PROJECTS_FILE, JSON.stringify(list, null, 2), 'utf8');
}

function getActiveCompanyCode(req) {
    return String(
        (req && req.company && req.company.code) ||
        (req && req.user && req.user.active_company_code) ||
        'HQ'
    ).toUpperCase().trim() || 'HQ';
}

function isActiveBranchContext(req) {
    if (req && req.company && !req.company.is_hq) return true;
    return getActiveCompanyCode(req) !== 'HQ';
}

function resolveUnitCost(prod, req) {
    if (!prod) return 0;
    if (isActiveBranchContext(req)) {
        const rawTier = Number(req && req.company && req.company.cost_price_tier);
        const tier = (rawTier >= 2 && rawTier <= 6) ? rawTier : 6;
        return Math.max(0, Math.round(parseFloat(prod[`price_${tier}`]) || 0));
    }
    return Math.max(0, Math.round(parseFloat(prod.import_price || prod.wholesale_price || 0) || 0));
}

function formatMoneyVnd(val) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(Number(val) || 0)) + ' đ';
}

function extractSolarHardwareSummary(items = []) {
    let panelBrand = '';
    let panelQty = 0;
    let inverterBrand = '';
    let inverterQty = 0;
    let batteryBrand = '';
    let batteryQty = 0;
    let batteryKwh = 0;

    for (const it of items) {
        const name = String(it.product_name || it.name || '').trim();
        const lower = name.toLowerCase();
        const qty = parseFloat(it.quantity || it.qty || 0) || 0;
        if (!name || qty <= 0) continue;

        if (!panelBrand && (lower.includes('tấm pin') || lower.includes('solar panel') || lower.includes('wp'))) {
            panelBrand = name;
            panelQty += Math.round(qty);
        } else if (lower.includes('tấm pin') || lower.includes('solar panel')) {
            panelQty += Math.round(qty);
        } else if (lower.includes('inverter') || lower.includes('biến tần')) {
            if (!inverterBrand) inverterBrand = name;
            inverterQty += Math.round(qty);
        } else if (lower.includes('pin lưu trữ') || lower.includes('lithium') || lower.includes('lifepo4') || lower.includes('kwh')) {
            if (!batteryBrand) batteryBrand = name;
            batteryQty += Math.round(qty);
            const kwhMatch = name.match(/(\d+(?:[.,]\d+)?)\s*kwh/i);
            if (kwhMatch) {
                batteryKwh += (parseFloat(kwhMatch[1].replace(',', '.')) || 0) * qty;
            }
        }
    }

    return {
        panel_brand: panelBrand || 'Tấm pin Solar theo BOQ',
        panel_qty: panelQty,
        inverter_brand: inverterBrand || 'Inverter theo BOQ',
        inverter_qty: inverterQty || 1,
        battery_brand: batteryBrand,
        battery_qty: batteryQty,
        battery_kwh: Math.round(batteryKwh * 10) / 10
    };
}

/**
 * 1. Tạo hoặc tìm Hồ sơ Khách hàng CRM và gắn chặt với Báo giá BOQ
 */
async function ensureCrmCustomerForWonQuotation({ dbPool, quotation, actorUser }) {
    const custName = String(quotation.customer_name || '').trim() || 'Khách hàng dự án Solar';
    const rawPhone = String(quotation.phone || '').trim();
    const digitsPhone = normalizePhone(rawPhone);
    const addr = String(quotation.address || '').trim();
    const qCode = String(quotation.quotation_code || '').trim();
    const saleName = String(quotation.sale_name || (actorUser && (actorUser.full_name || actorUser.name || actorUser.username)) || 'Hệ thống').trim();

    let customerId = quotation.customer_id ? parseInt(quotation.customer_id, 10) : null;
    let created = false;

    // Kiểm tra customer_id có còn tồn tại trong DB hiện tại không
    if (customerId) {
        const chk = await dbPool.query('SELECT id, full_name, name, phone FROM customers WHERE id = $1 LIMIT 1', [customerId]);
        if (!chk.rows.length) customerId = null;
    }

    // Tìm theo SĐT (chuẩn hóa chỉ lấy chữ số) hoặc Tên
    if (!customerId && digitsPhone.length >= 8) {
        const byPhone = await dbPool.query(
            `SELECT id FROM customers WHERE REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g') = $1 ORDER BY id ASC LIMIT 1`,
            [digitsPhone]
        );
        if (byPhone.rows.length > 0) customerId = byPhone.rows[0].id;
    }
    if (!customerId && custName && custName.toLowerCase() !== 'khách lẻ') {
        const byName = await dbPool.query(
            `SELECT id FROM customers WHERE LOWER(TRIM(COALESCE(full_name, name, ''))) = LOWER(TRIM($1)) ORDER BY id ASC LIMIT 1`,
            [custName]
        );
        if (byName.rows.length > 0) customerId = byName.rows[0].id;
    }

    // Chưa có trong CRM -> Tạo mới hồ sơ khách hàng
    if (!customerId) {
        const colsRes = await dbPool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'customers'`);
        const colSet = new Set(colsRes.rows.map(r => r.column_name));
        const insertCols = [];
        const insertVals = [];
        const add = (col, val) => {
            if (colSet.has(col) && val !== undefined) {
                insertCols.push(col);
                insertVals.push(val);
            }
        };

        const custCode = `KH-BOQ-${Date.now().toString().slice(-6)}`;
        add('customer_code', custCode);
        add('full_name', custName);
        add('name', custName);
        add('phone', rawPhone);
        add('address', addr);
        add('customer_type', 'DỰ ÁN SOLAR');
        add('source', 'BOQ_SOLAR');
        add('status', 'CHỐT ĐƠN');
        add('assigned_to', saleName);
        add('notes', `Tự động tạo khi khách chốt Báo giá BOQ ${qCode} — ${quotation.project_name || 'Dự án Solar'}`);

        const ph = insertCols.map((_, idx) => `$${idx + 1}`).join(', ');
        const ins = await dbPool.query(
            `INSERT INTO customers (${insertCols.join(', ')}) VALUES (${ph}) RETURNING id`,
            insertVals
        );
        customerId = ins.rows[0].id;
        created = true;
    }

    // Gắn customer_id vào bảng quotations để lịch sử báo giá liên kết chặt với hồ sơ CRM
    try {
        await dbPool.query(
            `UPDATE quotations SET customer_id = $1, updated_at = NOW() WHERE id = $2 OR UPPER(quotation_code) = UPPER($3)`,
            [customerId, parseInt(quotation.id, 10) || -1, qCode]
        );
    } catch (_) {}

    // Ghi nhật ký lịch sử chốt báo giá vào customer_logs (chống trùng lặp theo mã BOQ)
    try {
        const existLog = await dbPool.query(
            `SELECT id FROM customer_logs WHERE customer_id = $1 AND note LIKE $2 LIMIT 1`,
            [customerId, `%${qCode}%`]
        );
        if (!existLog.rows.length) {
            const logNote = `[KHÁCH CHỐT BOQ ${qCode}] Dự án: ${quotation.project_name || 'Hệ thống Điện Mặt Trời'} (${quotation.system_kwp || 0} kWp) • Giá trị: ${formatMoneyVnd(quotation.total_amount)}`;
            await dbPool.query(
                `INSERT INTO customer_logs (customer_id, note, status, handler, created_at, updated_at) VALUES ($1, $2, 'BOQ_WON', $3, NOW(), NOW())`,
                [customerId, logNote, saleName]
            );
        }
    } catch (_) {}

    return { customer_id: customerId, customer_name: custName, created };
}

/**
 * 2. Tạo Đơn hàng (`orders` + `order_items`) cho BOQ đã chốt nếu chưa có (để ghi nhận doanh thu & đặt PO Hội sở)
 */
async function ensureOrderForWonQuotation({ dbPool, req, quotation, customerId }) {
    const qCode = String(quotation.quotation_code || '').trim();

    // Kiểm tra đã có đơn hàng gắn với BOQ này chưa (Idempotent 100%)
    if (quotation.converted_order_id) {
        const existById = await dbPool.query('SELECT id, order_code FROM orders WHERE id = $1 LIMIT 1', [quotation.converted_order_id]);
        if (existById.rows.length > 0) {
            if (customerId) {
                await dbPool.query('UPDATE orders SET customer_id = COALESCE(customer_id, $1) WHERE id = $2', [customerId, existById.rows[0].id]).catch(() => {});
            }
            return { order_id: existById.rows[0].id, order_code: existById.rows[0].order_code, created: false };
        }
    }

    const existByNote = await dbPool.query(
        `SELECT id, order_code FROM orders WHERE notes LIKE $1 ORDER BY id DESC LIMIT 1`,
        [`%BOQ: ${qCode}%`]
    );
    if (existByNote.rows.length > 0) {
        const existing = existByNote.rows[0];
        if (customerId) {
            await dbPool.query('UPDATE orders SET customer_id = COALESCE(customer_id, $1) WHERE id = $2', [customerId, existing.id]).catch(() => {});
        }
        await dbPool.query(
            `UPDATE quotations SET status = 'WON', customer_id = COALESCE($1, customer_id), converted_order_code = $2, converted_order_id = $3, converted_at = COALESCE(converted_at, NOW()), updated_at = NOW() WHERE id = $4 OR UPPER(quotation_code) = UPPER($5)`,
            [customerId, existing.order_code, existing.id, parseInt(quotation.id, 10) || -1, qCode]
        ).catch(() => {});
        return { order_id: existing.id, order_code: existing.order_code, created: false };
    }

    // Tạo đơn hàng mới trong transaction
    const orderCode = 'DH-' + Date.now().toString().slice(-6);
    const items = Array.isArray(quotation.items) ? quotation.items : [];
    const laborItems = (quotation.include_labor !== false && Array.isArray(quotation.labor_items)) ? quotation.labor_items : [];
    const qItemPids = [...new Set(items.map(it => parseInt(it.product_id, 10)).filter(Boolean))];

    const qProdCostMap = new Map();
    if (qItemPids.length > 0) {
        const qProdRes = await (pool.hq || dbPool).query(
            `SELECT id,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price,
                    COALESCE(NULLIF(wholesale_price::text, '')::numeric, 0) AS wholesale_price,
                    price_2, price_3, price_4, price_5, price_6
             FROM products WHERE id = ANY($1::int[])`,
            [qItemPids]
        );
        qProdRes.rows.forEach(r => qProdCostMap.set(r.id, resolveUnitCost(r, req)));
    }

    const isBranchCtx = isActiveBranchContext(req);
    let qTotalCogs = 0;
    const preparedItems = items.map(it => {
        const qty = parseFloat(it.quantity || it.qty || 1) || 0;
        const price = parseFloat(it.price || it.unit_price || 0) || 0;
        const itemTotal = Math.round(qty * price);
        const pId = it.product_id ? parseInt(it.product_id, 10) : null;
        const dbCost = pId ? (qProdCostMap.get(pId) || 0) : 0;
        const unitCost = isBranchCtx && dbCost > 0
            ? dbCost
            : Math.max(0, Math.round(parseFloat(it.import_price || it.cost_price || it.wholesale_price) || dbCost));
        qTotalCogs += qty * unitCost;
        return { pId, sku: it.sku || '', name: it.product_name || it.name || 'Vật tư BOQ', qty, price, itemTotal, unitCost };
    });

    // Ghi nhận hạng mục nhân công thi công (nếu có) vào đơn hàng dự án để tổng doanh thu khớp 100% BOQ
    let laborRevenue = 0;
    let laborCost = 0;
    for (const l of laborItems) {
        const lQty = parseFloat(l.qty || l.quantity || 1) || 1;
        const lPrice = parseFloat(l.price || l.unit_price || 0) || 0;
        const lCost = parseFloat(l.cost || l.wholesale_price || 0) || Math.round(lPrice * 0.7);
        if (lPrice > 0) {
            laborRevenue += Math.round(lQty * lPrice);
            laborCost += Math.round(lQty * lCost);
        }
    }
    if (laborRevenue > 0) {
        qTotalCogs += laborCost;
        preparedItems.push({
            pId: null,
            sku: 'LABOR-EPC',
            name: `Thi công & lắp đặt hệ thống (${quotation.system_kwp || 0} kWp)`,
            qty: 1,
            price: laborRevenue,
            itemTotal: laborRevenue,
            unitCost: laborCost
        });
    }

    qTotalCogs = Math.round(qTotalCogs);
    const itemsSum = preparedItems.reduce((s, x) => s + x.itemTotal, 0);
    const qTotalAmt = Math.round(parseFloat(quotation.total_amount) || itemsSum || 0);
    const qGrossProfit = Math.round(qTotalAmt - qTotalCogs);

    const client = await dbPool.connect();
    let orderId = null;
    try {
        await client.query('BEGIN');
        const orderRes = await client.query(
            `INSERT INTO orders (
                order_code, customer_id, customer_name, customer_phone,
                subtotal_amount, total_amount, cost_of_goods, gross_profit, net_profit,
                status, created_at, notes
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', NOW(), $10)
             RETURNING id`,
            [
                orderCode,
                customerId || null,
                quotation.customer_name || 'Khách hàng dự án',
                quotation.phone || '',
                qTotalAmt,
                qTotalAmt,
                qTotalCogs,
                qGrossProfit,
                qGrossProfit,
                `Tạo tự động từ Báo Giá BOQ: ${qCode} • Dự án: ${quotation.project_name || ''}`
            ]
        );
        orderId = orderRes.rows[0].id;

        for (const it of preparedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [orderId, it.pId, it.sku, it.name, it.qty, it.price, it.itemTotal, it.unitCost]
            );
            if (it.pId) {
                await (pool.hq || client).query(
                    `UPDATE products SET stock_qty = stock_qty - $1 WHERE id = $2 AND stock_qty >= $1`,
                    [it.qty, it.pId]
                ).catch(() => {});
            }
        }

        await client.query(
            `UPDATE quotations
             SET status = 'WON', customer_id = COALESCE($1, customer_id), converted_order_code = $2, converted_order_id = $3, converted_at = NOW(), updated_at = NOW()
             WHERE id = $4 OR UPPER(quotation_code) = UPPER($5)`,
            [customerId || null, orderCode, orderId, parseInt(quotation.id, 10) || -1, qCode]
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    return { order_id: orderId, order_code: orderCode, created: true };
}

/**
 * 3. Tự động tạo Hồ sơ Dự án (bidding_projects.json) để theo dõi & điều phối gán đội thầu
 */
function ensureProjectForWonQuotation({ quotation, customerId, orderId, orderCode, companyCode, actorUser }) {
    const projects = readBiddingProjects();
    const qCode = String(quotation.quotation_code || '').trim().toUpperCase();
    const compCode = String(companyCode || 'HQ').toUpperCase().trim() || 'HQ';

    const existing = projects.find(p =>
        String(p.quotation_code || '').trim().toUpperCase() === qCode &&
        String(p.company_code || 'HQ').toUpperCase().trim() === compCode
    );
    if (existing) {
        return { project_id: existing.id, project_code: existing.project_code, created: false };
    }

    const newId = projects.length > 0 ? Math.max(...projects.map(d => Number(d.id) || 0)) + 1 : 1;
    const yyyy = new Date().getFullYear();
    const projectCode = `DA-${yyyy}-${String(newId).padStart(3, '0')}`;
    const items = Array.isArray(quotation.items) ? quotation.items : [];
    const laborItems = Array.isArray(quotation.labor_items) ? quotation.labor_items : [];
    const hw = extractSolarHardwareSummary(items);
    const totalLabor = laborItems.reduce((s, l) => s + ((parseFloat(l.qty || l.quantity || 1) || 1) * (parseFloat(l.price || l.unit_price || 0) || 0)), 0);

    const sysMap = { HYBRID: 'Hybrid', ONGRID: 'On-Grid', OFFGRID: 'Off-Grid', PUMP: 'Solar Pump' };
    const sysType = sysMap[String(quotation.system_type || 'HYBRID').toUpperCase()] || 'Hybrid';
    const contractVal = Math.round(parseFloat(quotation.total_amount) || 0);
    const estCost = Math.round(parseFloat(quotation.total_cost) || 0);

    const newProject = {
        id: newId,
        project_code: projectCode,
        company_code: compCode,
        quotation_id: quotation.id || null,
        quotation_code: quotation.quotation_code || '',
        order_id: orderId || null,
        order_code: orderCode || '',
        customer_id: customerId || null,
        project_name: quotation.project_name || `Dự Án Điện Mặt Trời ${sysType} ${quotation.system_kwp || 0}kWp — ${quotation.customer_name || ''}`.trim(),
        customer_name: quotation.customer_name || 'Khách Hàng',
        customer_phone: quotation.phone || '',
        customer_contact_person: quotation.customer_name || '',
        province_city: '',
        district: '',
        address: quotation.address || '',
        distance_km: 0,
        gps_location: '',
        customer_type: 'Nhà dân',
        system_type: sysType,
        capacity_kwp: parseFloat(quotation.system_kwp) || 0,
        inverter_brand: hw.inverter_brand,
        inverter_qty: hw.inverter_qty,
        panel_brand: hw.panel_brand,
        panel_qty: hw.panel_qty,
        battery_kwh: hw.battery_kwh,
        battery_brand: hw.battery_brand,
        battery_qty: hw.battery_qty,
        roof_type: 'Mái tôn',
        roof_direction: 'Hướng Nam',
        roof_pitch: '15 độ',
        floor_count: '2 tầng',
        ladder_access: 'Lối thang bộ lên mái',
        contract_value: contractVal,
        estimated_cost: estCost,
        estimated_profit: Math.max(0, contractVal - estCost),
        labor_cost: Math.round(totalLabor),
        assigned_contractor_id: null,
        assigned_contractor_name: 'Chưa chỉ định',
        assigned_supervisor_id: null,
        assigned_supervisor_name: 'Chưa chỉ định',
        assigned_supplier_id: null,
        assigned_supplier_name: compCode === 'HQ' ? 'Kho Tổng SUNGO' : 'Hội sở SUNGO (Tự động đặt PO)',
        expected_start_date: '',
        expected_end_date: '',
        sales_pic: quotation.sale_name || (actorUser && (actorUser.full_name || actorUser.name || actorUser.username)) || 'Admin',
        lead_engineer: 'Chờ phân công',
        site_notes: `Tự động tạo khi khách chốt Báo giá BOQ ${quotation.quotation_code || ''} (Đơn hàng: ${orderCode || '---'})`,
        construction_requirements: quotation.notes || '',
        survey_photos: [],
        bom_items: items.map(it => ({
            sku: it.sku || '',
            name: it.product_name || it.name || 'Vật tư Solar',
            qty: parseFloat(it.quantity || it.qty || 1) || 1,
            unit: it.unit || 'Bộ',
            note: it.spec || it.description || ''
        })),
        work_scope: [
            'Vận chuyển thiết bị và tấm pin lên mái an toàn',
            'Lắp ray nhôm và phụ kiện khung giàn',
            'Lắp đặt và đấu nối các chuỗi tấm pin DC',
            'Treo biến tần Inverter và tủ điện bảo vệ AC/DC',
            'Lắp đặt pin lưu trữ và kết nối BMS (nếu có)',
            'Đấu nối tiếp địa chống sét đạt tiêu chuẩn < 4 Ohm',
            'Cài đặt App giám sát, kết nối Wifi và cấu hình CT bám tải',
            'Dọn dẹp vệ sinh công trường và bàn giao khách hàng'
        ],
        status: 'OPEN_BIDDING',
        progress: 0,
        checkin_data: null,
        acceptance_documents: [],
        settlement_status: 'Chưa thanh toán',
        settlement_amount: 0,
        evaluation: null,
        created_at: new Date().toISOString()
    };

    projects.push(newProject);
    writeBiddingProjects(projects);
    return { project_id: newId, project_code: projectCode, created: true };
}

/**
 * Orchestrator tổng: chạy đủ 4 bước tự động khi khách chốt BOQ
 */
async function runBoqWonAutomation({ dbPool, req, quotation }) {
    const activePool = dbPool || pool;
    const companyCode = getActiveCompanyCode(req);
    const result = {
        company_code: companyCode,
        crm: null,
        order: null,
        intercompany_po: null,
        project: null,
        errors: []
    };

    // Bước 1: Tự tạo / gắn Hồ sơ CRM & lịch sử báo giá
    try {
        result.crm = await ensureCrmCustomerForWonQuotation({
            dbPool: activePool,
            quotation,
            actorUser: req && req.user
        });
    } catch (e) {
        console.error('[BoqWonAutomation] Lỗi CRM:', e.message);
        result.errors.push('CRM: ' + e.message);
    }

    const customerId = result.crm ? result.crm.customer_id : (quotation.customer_id || null);

    // Bước 2: Tự tạo Đơn hàng dự án (ghi nhận doanh thu & chi tiết vật tư)
    try {
        result.order = await ensureOrderForWonQuotation({
            dbPool: activePool,
            req,
            quotation,
            customerId
        });
    } catch (e) {
        console.error('[BoqWonAutomation] Lỗi tạo Đơn hàng:', e.message);
        result.errors.push('Order: ' + e.message);
    }

    const orderId = result.order ? result.order.order_id : (quotation.converted_order_id || null);
    const orderCode = result.order ? result.order.order_code : (quotation.converted_order_code || '');

    // Bước 3: Nếu là Công ty con / Chi nhánh -> Tự động lên PO đặt vật tư từ Hội sở + Đơn hàng PROCESSING bên Hội sở
    if (req && req.company && !req.company.is_hq && orderId) {
        try {
            const icRes = await intercompanyOrderService.syncSubsidiaryOrderToHq({
                subPool: activePool,
                subCompany: req.company,
                orderId,
                actorUser: req.user,
                allowAnyStatus: true,
                sourceLabel: `Chốt Báo Giá BOQ ${quotation.quotation_code || ''}`
            });
            result.intercompany_po = icRes;
        } catch (e) {
            console.error('[BoqWonAutomation] Lỗi tạo PO Hội sở:', e.message);
            result.errors.push('PO Hội sở: ' + e.message);
        }
    }

    // Bước 4: Tự động tạo Hồ sơ Dự án (Dự Án & Chỉ Định Thầu) để theo dõi & giao đội thầu
    try {
        result.project = ensureProjectForWonQuotation({
            quotation,
            customerId,
            orderId,
            orderCode,
            companyCode,
            actorUser: req && req.user
        });
    } catch (e) {
        console.error('[BoqWonAutomation] Lỗi tạo Hồ sơ Dự án:', e.message);
        result.errors.push('Dự án: ' + e.message);
    }

    return result;
}

module.exports = {
    runBoqWonAutomation,
    ensureCrmCustomerForWonQuotation,
    ensureOrderForWonQuotation,
    ensureProjectForWonQuotation
};
