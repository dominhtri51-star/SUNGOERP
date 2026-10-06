const express = require('express');
const router = express.Router();
const pool = require('../config/database.js');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const googleDriveService = require('../services/googleDrive.service');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 }
});

// Helper: Chuyển đổi số thành chữ tiếng Việt chuẩn cho tiền tệ
function docSoThanhChu(so) {
    if (!so || isNaN(so) || so == 0) return 'Không đồng';
    const ChuSo = [' không ', ' một ', ' hai ', ' ba ', ' bốn ', ' năm ', ' sáu ', ' bảy ', ' tám ', ' chín '];
    const Tien = ['', ' nghìn', ' triệu', ' tỷ', ' nghìn tỷ', ' triệu tỷ'];
    
    function docBlock3(so) {
        let tram = Math.floor(so / 100);
        let chuc = Math.floor((so % 100) / 10);
        let donvi = so % 10;
        let ketQua = '';
        if (tram == 0 && chuc == 0 && donvi == 0) return '';
        if (tram != 0) {
            ketQua += ChuSo[tram] + 'trăm';
            if (chuc == 0 && donvi != 0) ketQua += ' linh';
        }
        if (chuc != 0 && chuc != 1) {
            ketQua += ChuSo[chuc] + 'mươi';
            if (chuc == 0 && donvi != 0) ketQua += ' linh';
        }
        if (chuc == 1) ketQua += ' mười';
        switch (donvi) {
            case 1:
                if (chuc != 0 && chuc != 1) ketQua += ' mốt';
                else ketQua += ChuSo[donvi];
                break;
            case 5:
                if (chuc == 0) ketQua += ChuSo[donvi];
                else ketQua += ' lăm';
                break;
            default:
                if (donvi != 0) ketQua += ChuSo[donvi];
                break;
        }
        return ketQua;
    }

    let viTri = [];
    let soTam = Math.abs(Math.round(so));
    while (soTam > 0) {
        viTri.push(soTam % 1000);
        soTam = Math.floor(soTam / 1000);
    }

    let chuoi = '';
    for (let i = viTri.length - 1; i >= 0; i--) {
        let block = docBlock3(viTri[i]);
        if (block != '') {
            chuoi += block + Tien[i];
        }
    }

    chuoi = chuoi.trim();
    if (!chuoi) return 'Không đồng';
    chuoi = chuoi.charAt(0).toUpperCase() + chuoi.slice(1) + ' đồng';
    return chuoi.replace(/\s+/g, ' ');
}

// Helper: Tự động phân tích & trích xuất Thông số kỹ thuật và Chế độ Bảo hành từ Tên & Nội dung sản phẩm
function detectProductSpecsAndWarranty(productName = '', description = '', category = '', sku = '') {
    const rawText = `${productName} ${description} ${category} ${sku}`.trim();
    const lowerText = rawText.toLowerCase();

    let warranty = '';
    let specs = '';

    // 1. Nhận diện thời hạn bảo hành từ chuỗi
    // Check pattern 12/30 hoặc 12/25 năm
    if (/12\s*[\/-]\s*(?:25|30)\s*năm/i.test(rawText)) {
        warranty = '12 năm vật lý, 25 - 30 năm hiệu suất trên 80%';
    } else if (/(?:bảo\s*hành|bh)[:\s]*(\d+)\s*[\/-]\s*(\d+)\s*năm/i.test(rawText)) {
        const m = rawText.match(/(?:bảo\s*hành|bh)[:\s]*(\d+)\s*[\/-]\s*(\d+)\s*năm/i);
        warranty = `${m[1]} năm vật lý, ${m[2]} năm hiệu suất trên 80%`;
    } else if (/(?:bảo\s*hành|bh)[:\s]*(\d+)\s*(năm|nam|year|years|y)/i.test(rawText)) {
        const m = rawText.match(/(?:bảo\s*hành|bh)[:\s]*(\d+)\s*(năm|nam|year|years|y)/i);
        const num = parseInt(m[1], 10);
        warranty = num < 10 ? `0${num} năm chính hãng` : `${num} năm chính hãng`;
    } else if (/(\d+)\s*(?:năm|nam)\s*(?:bảo\s*hành|bh)/i.test(rawText)) {
        const m = rawText.match(/(\d+)\s*(?:năm|nam)\s*(?:bảo\s*hành|bh)/i);
        const num = parseInt(m[1], 10);
        warranty = num < 10 ? `0${num} năm chính hãng` : `${num} năm chính hãng`;
    } else if (/(?:bảo\s*hành|bh)[:\s]*(\d+)\s*(tháng|thang|m|months|t\b)/i.test(rawText)) {
        const m = rawText.match(/(?:bảo\s*hành|bh)[:\s]*(\d+)\s*(tháng|thang|m|months|t\b)/i);
        const num = parseInt(m[1], 10);
        if (num >= 12 && num % 12 === 0) {
            const yr = num / 12;
            warranty = yr < 10 ? `0${yr} năm (${num} tháng) chính hãng` : `${yr} năm chính hãng`;
        } else {
            warranty = `${num} tháng chính hãng`;
        }
    } else if (/1\s*đổi\s*1/i.test(rawText)) {
        warranty = '01 đổi 01 trong 12 tháng đầu, bảo hành 05 năm';
    }

    // Nếu chưa nhận diện được số năm cụ thể, suy luận theo Danh mục / Tên thiết bị chuẩn ngành Solar
    if (!warranty) {
        if (lowerText.includes('pin') && (lowerText.includes('jinko') || lowerText.includes('longi') || lowerText.includes('canadian') || lowerText.includes('trina') || lowerText.includes('mono') || lowerText.includes('n-type') || lowerText.includes('topcon') || lowerText.includes('mặt trời') || lowerText.includes('solar') || lowerText.includes('panel') || lowerText.includes('620w') || lowerText.includes('550w') || lowerText.includes('580w'))) {
            warranty = '12 năm vật lý (sản phẩm), 25 - 30 năm hiệu suất phát điện >80%';
        } else if (lowerText.includes('inverter') || lowerText.includes('biến tần') || lowerText.includes('deye') || lowerText.includes('huawei') || lowerText.includes('sungrow') || lowerText.includes('sofar') || lowerText.includes('growatt') || lowerText.includes('hybrid') || lowerText.includes('on-grid') || lowerText.includes('off-grid')) {
            warranty = '05 năm chính hãng theo tiêu chuẩn nhà sản xuất';
        } else if (lowerText.includes('pin lưu trữ') || lowerText.includes('lithium') || lowerText.includes('lifepo4') || lowerText.includes('ebox') || lowerText.includes('apess') || lowerText.includes('ufo') || lowerText.includes('battery') || lowerText.includes('kwh')) {
            warranty = '05 năm chính hãng (đảm bảo ≥6.000 chu kỳ nạp xả DOD 90%)';
        } else if (lowerText.includes('bơm') || lowerText.includes('pump') || lowerText.includes('vfd')) {
            warranty = '02 năm chính hãng';
        } else if (lowerText.includes('tủ điện') || lowerText.includes('ats') || lowerText.includes('mcb') || lowerText.includes('mccb') || lowerText.includes('cáp') || lowerText.includes('rail') || lowerText.includes('kẹp') || lowerText.includes('khung')) {
            warranty = '02 năm hệ thống cơ điện & lắp đặt kỹ thuật';
        } else {
            warranty = '01 - 02 năm chính hãng theo tiêu chuẩn của nhà sản xuất';
        }
    }

    // 2. Nhận diện & Trích xuất thông số kỹ thuật (specs)
    if (description && description.trim().length > 10) {
        // Tinh lọc mô tả kỹ thuật
        const lines = description.split('\n')
            .map(l => l.trim().replace(/^[-•*]\s*/, ''))
            .filter(l => l.length > 3 && !l.toLowerCase().startsWith('bảo hành') && !l.toLowerCase().startsWith('bh:'));
        
        if (lines.length > 0) {
            specs = lines.slice(0, 3).join(', ');
        }
    }

    if (!specs) {
        // Tự động tổng hợp specs cơ bản dựa theo tên sản phẩm
        if (lowerText.includes('deye') && lowerText.includes('hybrid')) {
            specs = 'Chuẩn chống nước ngoài trời IP65, 2 MPPT, WiFi Dongle giám sát 24/7, chuyển mạch UPS <4ms';
        } else if (lowerText.includes('ebox') || lowerText.includes('apess') || (lowerText.includes('lithium') && lowerText.includes('kwh'))) {
            specs = 'Cell Pin LiFePO4 thế hệ mới, Smart BMS bảo vệ quá áp/quá dòng/quá nhiệt, giao tiếp CAN/RS485';
        } else if (lowerText.includes('n-type') || lowerText.includes('topcon') || lowerText.includes('2 mặt kính') || lowerText.includes('jinko')) {
            specs = 'Công nghệ N-Type TopCon 2 mặt kính, hiệu suất chuyển đổi >22.5%, chống suy hao PID';
        } else if (lowerText.includes('bơm') || lowerText.includes('pump')) {
            specs = 'Động cơ AC/DC không chổi than, tiết kiệm điện, chịu áp lực cao, chuẩn chống nước IP68';
        } else if (lowerText.includes('kẹp') || lowerText.includes('rail') || lowerText.includes('nhôm')) {
            specs = 'Hợp kim nhôm Anodized AL6005-T5 chống rỉ sét, bu lông Inox 304 chịu lực gió cấp 12';
        } else if (lowerText.includes('tủ điện') || lowerText.includes('ats')) {
            specs = 'Vỏ tủ sơn tĩnh điện chống nước IP65, tích hợp chống sét lan truyền SPD & cắt lọc sét';
        } else {
            specs = 'Tiêu chuẩn chất lượng chính hãng, có chứng chỉ CO/CQ và Test Report từ nhà sản xuất';
        }
    }

    return { specs, warranty };
}

// 1. GET: Danh sách Hợp đồng & Thống kê KPI
router.get('/', async (req, res) => {
    try {
        const { type, status, search } = req.query;
        let query = `SELECT * FROM contracts`;
        const params = [];
        const conditions = [];

        if (type && type !== 'ALL') {
            params.push(type);
            conditions.push(`contract_type = $${params.length}`);
        }
        if (status && status !== 'ALL') {
            params.push(status);
            conditions.push(`payment_status = $${params.length}`);
        }
        if (search && search.trim()) {
            params.push(`%${search.trim()}%`);
            conditions.push(`(contract_code ILIKE $${params.length} OR customer_name ILIKE $${params.length} OR customer_company ILIKE $${params.length} OR order_code ILIKE $${params.length})`);
        }

        if (conditions.length > 0) {
            query += ' WHERE ' + conditions.join(' AND ');
        }
        query += ' ORDER BY id DESC';

        const contracts = await pool.query(query, params);

        let totalExpected = 0;
        let totalCollected = 0;
        let totalDebt = 0;
        let countMuaBan = 0;
        let countThiCong = 0;
        let countNguyenTac = 0;

        for (let c of contracts.rows) {
            const payments = await pool.query(`SELECT * FROM contract_payments WHERE contract_id = $1 ORDER BY payment_date DESC, id DESC`, [c.id]);
            c.history = payments.rows;

            if (typeof c.items_snapshot === 'string') {
                try { c.items_snapshot = JSON.parse(c.items_snapshot); } catch(e) { c.items_snapshot = []; }
            }
            if (typeof c.payment_terms === 'string') {
                try { c.payment_terms = JSON.parse(c.payment_terms); } catch(e) { c.payment_terms = []; }
            }
            if (typeof c.signing_request === 'string') {
                try { c.signing_request = JSON.parse(c.signing_request); } catch(e) { c.signing_request = null; }
            }
            if (typeof c.digital_stamp_a === 'string') {
                try { c.digital_stamp_a = JSON.parse(c.digital_stamp_a); } catch(e) { c.digital_stamp_a = null; }
            }
            if (typeof c.digital_stamp_b === 'string') {
                try { c.digital_stamp_b = JSON.parse(c.digital_stamp_b); } catch(e) { c.digital_stamp_b = null; }
            }

            if (!c.signing_token) {
                const tok = crypto.randomBytes(16).toString('hex');
                await pool.query('UPDATE contracts SET signing_token = $1 WHERE id = $2', [tok, c.id]);
                c.signing_token = tok;
            }

            const val = parseFloat(c.total_value || 0);
            const paid = parseFloat(c.paid_amount || 0);
            totalExpected += val;
            totalCollected += paid;
            if (val > paid) totalDebt += (val - paid);

            if (c.contract_type === 'MUA_BAN') countMuaBan++;
            else if (c.contract_type === 'THI_CONG') countThiCong++;
            else if (c.contract_type === 'NGUYEN_TAC') countNguyenTac++;
        }

        res.json({
            success: true,
            summary: {
                total_expected: totalExpected,
                total_collected: totalCollected,
                total_debt: totalDebt,
                count_total: contracts.rows.length,
                count_mua_ban: countMuaBan,
                count_thi_cong: countThiCong,
                count_nguyen_tac: countNguyenTac
            },
            data: contracts.rows
        });
    } catch (err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

// 1b. GET: LẤY CẤU HÌNH CHỨNG THƯ SỐ & CHỮ KÝ SỐ DOANH NGHIỆP
router.get('/digital-cert-settings', async (req, res) => {
    try {
        const result = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'digital_cert_config'");
        let config = {
            company_name: 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
            tax_code: '0315614349',
            representative: 'ÔNG ĐỖ MINH TRÍ',
            position: 'Giám Đốc',
            ca_provider: 'NewCA',
            cert_serial: '',
            cert_valid_from: '2024-01-01',
            cert_valid_to: '2027-12-31',
            signing_method: 'USB Token Chuyên Dụng',
            stamp_type: 'VECTOR_STAMP',
            stamp_image_url: '',
            bank_account: '19134128005010',
            bank_name: 'Techcombank - Ngân hàng TMCP Kỹ Thương Việt Nam',
            headquarters: 'Tầng 2, Tòa nhà Mộc Gia số 121A - 123 – 125 Tân Thắng, Phường Tân Sơn Nhì, Thành phố Hồ Chí Minh',
            hotline: '0855.959.656 / 0359.591.212',
            director_pin: '123456'
        };

        if (result.rows.length > 0 && result.rows[0].setting_value) {
            try {
                config = { ...config, ...JSON.parse(result.rows[0].setting_value) };
            } catch(e) {}
        }
        res.json({ success: true, data: config });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1c. POST: LƯU CẤU HÌNH CHỨNG THƯ SỐ & CHỮ KÝ SỐ DOANH NGHIỆP
router.post('/digital-cert-settings', async (req, res) => {
    try {
        const config = req.body;
        await pool.query(`
            INSERT INTO system_settings (setting_key, setting_value) 
            VALUES ('digital_cert_config', $1) 
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
        `, [JSON.stringify(config)]);

        res.json({ success: true, message: '✅ Đã lưu cấu hình Chứng Thư Số & Chữ Ký Số Doanh Nghiệp thành công!', data: config });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1d. PUBLIC API: LẤY CHI TIẾT HỢP ĐỒNG QUA SIGNING TOKEN (CHO KHÁCH HÀNG KÝ ONLINE)
router.get('/public/sign/:token', async (req, res) => {
    try {
        const result = await pool.query(`SELECT * FROM contracts WHERE signing_token = $1`, [req.params.token]);
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng hoặc đường link ký đã hết hạn!' });

        const contract = result.rows[0];
        const payments = await pool.query(`SELECT * FROM contract_payments WHERE contract_id = $1 ORDER BY payment_date DESC, id DESC`, [contract.id]);
        contract.history = payments.rows;

        if (typeof contract.items_snapshot === 'string') {
            try { contract.items_snapshot = JSON.parse(contract.items_snapshot); } catch(e) { contract.items_snapshot = []; }
        }
        if (typeof contract.payment_terms === 'string') {
            try { contract.payment_terms = JSON.parse(contract.payment_terms); } catch(e) { contract.payment_terms = []; }
        }
        if (typeof contract.signing_request === 'string') {
            try { contract.signing_request = JSON.parse(contract.signing_request); } catch(e) { contract.signing_request = null; }
        }
        if (typeof contract.digital_stamp_a === 'string') {
            try { contract.digital_stamp_a = JSON.parse(contract.digital_stamp_a); } catch(e) { contract.digital_stamp_a = null; }
        }
        if (typeof contract.digital_stamp_b === 'string') {
            try { contract.digital_stamp_b = JSON.parse(contract.digital_stamp_b); } catch(e) { contract.digital_stamp_b = null; }
        }

        // Lấy cấu hình công ty SUNGO
        const certRes = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'digital_cert_config'");
        let certConfig = {
            company_name: 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
            tax_code: '0315614349',
            representative: 'ÔNG ĐỖ MINH TRÍ',
            position: 'Giám Đốc',
            ca_provider: 'NewCA',
            bank_account: '19134128005010',
            bank_name: 'Techcombank',
            headquarters: 'Tầng 2, Tòa nhà Mộc Gia số 121A - 123 – 125 Tân Thắng, Phường Tân Sơn Nhì, Thành phố Hồ Chí Minh',
            hotline: '0855.959.656 / 0359.591.212'
        };
        if (certRes.rows.length > 0 && certRes.rows[0].setting_value) {
            try { certConfig = { ...certConfig, ...JSON.parse(certRes.rows[0].setting_value) }; } catch(e) {}
        }

        res.json({ success: true, data: contract, certConfig });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1e. PUBLIC API: KHÁCH HÀNG (BÊN A) KÝ TAY ĐIỆN TỬ QUA LINK
router.post('/public/sign-e-sig/:token', async (req, res) => {
    try {
        const { signature_base64 } = req.body;
        if (!signature_base64) return res.status(400).json({ success: false, error: 'Vui lòng cung cấp chữ ký điện tử!' });

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET e_signature_a = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE signing_token = $2
            RETURNING *
        `, [signature_base64, req.params.token]);

        if (updateRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng!' });

        res.json({ success: true, message: '✅ Bên A đã ký tay điện tử thành công!', data: updateRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1f. PUBLIC API: KHÁCH HÀNG DOANH NGHIỆP (BÊN A) ĐÓNG DẤU CHỮ KÝ SỐ CA QUA LINK
router.post('/public/sign-digital-stamp/:token', async (req, res) => {
    try {
        const { company_name, tax_code, representative, position, ca_provider, cert_serial, note } = req.body;
        const contractRes = await pool.query(`SELECT * FROM contracts WHERE signing_token = $1`, [req.params.token]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng!' });

        const contract = contractRes.rows[0];
        const timestamp = new Date().toISOString();
        const compName = (company_name || contract.customer_company || contract.customer_name).toUpperCase();
        const compTax = tax_code || contract.customer_taxcode || '';
        const signerName = (representative || contract.customer_representative || contract.customer_name).toUpperCase();
        const signerPos = position || contract.customer_position || 'Đại diện theo pháp luật';
        const caProv = ca_provider || 'Doanh Nghiệp CA';

        const hashInput = `${contract.contract_code}-${contract.total_value}-${compName}-${compTax}-${signerName}-${timestamp}`;
        const hash = crypto.createHash('sha256').update(hashInput).digest('hex').toUpperCase();

        const stampA = {
            company: compName,
            tax_code: compTax,
            representative: signerName,
            position: signerPos,
            signer: `${signerName} - ${signerPos}`.toUpperCase(),
            ca_provider: caProv,
            certificate_authority: `${caProv} Certified`,
            certificate_serial: cert_serial ? cert_serial.trim() : null,
            note: note || 'Bên A xác nhận ký số và cam kết thực hiện hợp đồng',
            signed_at: timestamp,
            hash: hash,
            is_valid: true
        };

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET digital_stamp_a = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `, [JSON.stringify(stampA), contract.id]);

        res.json({
            success: true,
            message: `✅ Khách hàng (${compName}) đã đóng dấu chữ ký số Doanh nghiệp thành công!`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1g. PUBLIC API: KHÁCH HÀNG TẢI FILE HỢP ĐỒNG ĐÃ KÝ LÊN QUA LINK
router.post('/public/upload-signed-file/:token', upload.single('signed_file'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn file hợp đồng đã ký (PDF hoặc Ảnh scan)!' });
        
        const uploadResult = await googleDriveService.uploadFile({
            buffer: req.file.buffer,
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            subfolder: 'contracts'
        });

        const fileUrl = uploadResult.url;
        const fileName = req.file.originalname;

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET signed_file_url = $1,
                signed_file_name = $2,
                signed_file_uploaded_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE signing_token = $3
            RETURNING *
        `, [fileUrl, fileName, req.params.token]);

        if (updateRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng!' });

        res.json({
            success: true,
            message: `✅ Đã tải file hợp đồng đã ký (${fileName}) lên hệ thống thành công!`,
            file_url: fileUrl,
            storage: uploadResult.storage,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. GET: Chi tiết 1 Hợp đồng
router.get('/:id', async (req, res) => {
    try {
        const result = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const contract = result.rows[0];

        // Tự động gán signing_token nếu chưa có
        if (!contract.signing_token) {
            const tok = crypto.randomBytes(16).toString('hex');
            await pool.query('UPDATE contracts SET signing_token = $1 WHERE id = $2', [tok, contract.id]);
            contract.signing_token = tok;
        }

        const payments = await pool.query(`SELECT * FROM contract_payments WHERE contract_id = $1 ORDER BY payment_date DESC, id DESC`, [contract.id]);
        contract.history = payments.rows;

        if (typeof contract.items_snapshot === 'string') {
            try { contract.items_snapshot = JSON.parse(contract.items_snapshot); } catch(e) { contract.items_snapshot = []; }
        }
        if (typeof contract.payment_terms === 'string') {
            try { contract.payment_terms = JSON.parse(contract.payment_terms); } catch(e) { contract.payment_terms = []; }
        }
        if (typeof contract.signing_request === 'string') {
            try { contract.signing_request = JSON.parse(contract.signing_request); } catch(e) { contract.signing_request = null; }
        }
        if (typeof contract.digital_stamp_a === 'string') {
            try { contract.digital_stamp_a = JSON.parse(contract.digital_stamp_a); } catch(e) { contract.digital_stamp_a = null; }
        }
        if (typeof contract.digital_stamp_b === 'string') {
            try { contract.digital_stamp_b = JSON.parse(contract.digital_stamp_b); } catch(e) { contract.digital_stamp_b = null; }
        }

        res.json({ success: true, data: contract });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2b. POST: TỰ ĐỘNG NHẬN DIỆN THÔNG SỐ & BẢO HÀNH CHO DANH SÁCH SẢN PHẨM
router.post('/detect-specs-warranty', async (req, res) => {
    try {
        const { items } = req.body;
        if (!Array.isArray(items)) {
            return res.status(400).json({ success: false, error: 'Dữ liệu items không hợp lệ' });
        }

        const results = [];
        for (const it of items) {
            let desc = it.description || '';
            let cat = it.category || '';
            let sku = it.sku || '';

            // Nếu có product_id mà thiếu mô tả/danh mục, tìm trong database
            if (it.product_id && (!desc || !cat)) {
                const pRes = await pool.query("SELECT description, category, sku, accounting_name, accounting_code, product_name FROM products WHERE id = $1", [it.product_id]);
                if (pRes.rows.length > 0) {
                    desc = desc || pRes.rows[0].description || '';
                    cat = cat || pRes.rows[0].category || '';
                    sku = sku || pRes.rows[0].accounting_code || pRes.rows[0].sku || '';
                    it.accounting_name = it.accounting_name || pRes.rows[0].accounting_name || '';
                    it.commercial_name = it.commercial_name || pRes.rows[0].product_name || '';
                }
            } else if (it.product_name && (!desc || !cat)) {
                const pRes = await pool.query("SELECT description, category, sku, accounting_name, accounting_code, product_name FROM products WHERE product_name ILIKE $1 OR accounting_name ILIKE $1 LIMIT 1", [it.product_name.trim()]);
                if (pRes.rows.length > 0) {
                    desc = desc || pRes.rows[0].description || '';
                    cat = cat || pRes.rows[0].category || '';
                    sku = sku || pRes.rows[0].accounting_code || pRes.rows[0].sku || '';
                    it.accounting_name = it.accounting_name || pRes.rows[0].accounting_name || '';
                    it.commercial_name = it.commercial_name || pRes.rows[0].product_name || '';
                }
            }

            const detected = detectProductSpecsAndWarranty(it.commercial_name || it.product_name || '', desc, cat, sku);
            results.push({
                ...it,
                sku: sku || it.sku || '',
                accounting_name: it.accounting_name || '',
                commercial_name: it.commercial_name || '',
                specs: it.specs || detected.specs,
                warranty: it.warranty || detected.warranty
            });
        }

        res.json({ success: true, data: results });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2c. PUT: CẬP NHẬT NHANH DANH SÁCH HÀNG HÓA & TÊN KẾ TOÁN TRONG HỢP ĐỒNG
router.put('/:id/items', async (req, res) => {
    try {
        const { items } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, error: 'Danh sách mặt hàng không hợp lệ!' });
        }

        let calculatedTotal = 0;
        const formattedItems = items.map((it, idx) => {
            const qty = parseFloat(it.quantity || 1);
            const price = parseFloat(it.price || 0);
            const lineTotal = qty * price;
            calculatedTotal += lineTotal;

            const pName = (it.product_name || '').trim() || 'Sản phẩm';
            const detected = detectProductSpecsAndWarranty(it.commercial_name || pName, it.description, it.category, it.sku);

            return {
                stt: idx + 1,
                product_id: it.product_id || null,
                sku: it.sku || '',
                product_name: pName,
                accounting_name: it.accounting_name || '',
                commercial_name: it.commercial_name || '',
                unit: it.unit || 'Bộ',
                quantity: qty,
                price: price,
                total_amount: lineTotal,
                specs: it.specs || detected.specs,
                warranty: it.warranty || detected.warranty
            };
        });

        const totalValue = req.body.total_value !== undefined ? parseFloat(req.body.total_value) : calculatedTotal;
        const totalValueText = docSoThanhChu(totalValue);

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET items_snapshot = $1,
                total_value = $2,
                total_value_text = $3,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $4
            RETURNING *
        `, [JSON.stringify(formattedItems), totalValue, totalValueText, req.params.id]);

        if (updateRes.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng!' });
        }

        res.json({
            success: true,
            message: 'Đã cập nhật danh sách hàng hóa và tên kế toán trong hợp đồng thành công!',
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2d. POST: ĐỒNG BỘ TOÀN BỘ TÊN HÀNG HÓA SANG TÊN KẾ TOÁN GỐC TỪ DANH MỤC SẢN PHẨM
router.post('/:id/sync-accounting-names', async (req, res) => {
    try {
        const cRes = await pool.query('SELECT id, items_snapshot FROM contracts WHERE id = $1', [req.params.id]);
        if (cRes.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng!' });
        }

        let items = cRes.rows[0].items_snapshot || [];
        if (typeof items === 'string') {
            try { items = JSON.parse(items); } catch(e) { items = []; }
        }

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, error: 'Hợp đồng chưa có danh sách mặt hàng!' });
        }

        let syncedCount = 0;
        const updatedItems = [];

        for (const it of items) {
            let pRow = null;
            if (it.product_id) {
                const pRes = await pool.query('SELECT id, product_name, accounting_name, accounting_code, sku, unit FROM products WHERE id = $1', [it.product_id]);
                if (pRes.rows.length > 0) pRow = pRes.rows[0];
            }
            if (!pRow && it.sku) {
                const pRes = await pool.query('SELECT id, product_name, accounting_name, accounting_code, sku, unit FROM products WHERE sku = $1 OR accounting_code = $1 LIMIT 1', [it.sku]);
                if (pRes.rows.length > 0) pRow = pRes.rows[0];
            }
            if (!pRow && it.product_name) {
                const pRes = await pool.query('SELECT id, product_name, accounting_name, accounting_code, sku, unit FROM products WHERE product_name ILIKE $1 OR accounting_name ILIKE $1 LIMIT 1', [it.product_name.trim()]);
                if (pRes.rows.length > 0) pRow = pRes.rows[0];
            }

            if (pRow && pRow.accounting_name && pRow.accounting_name.trim()) {
                const accName = pRow.accounting_name.trim();
                updatedItems.push({
                    ...it,
                    product_id: pRow.id || it.product_id,
                    sku: pRow.accounting_code || pRow.sku || it.sku,
                    accounting_name: accName,
                    commercial_name: it.commercial_name || pRow.product_name || it.product_name,
                    product_name: accName
                });
                syncedCount++;
            } else {
                updatedItems.push(it);
            }
        }

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET items_snapshot = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `, [JSON.stringify(updatedItems), req.params.id]);

        res.json({
            success: true,
            message: `Đã đồng bộ thành công ${syncedCount}/${items.length} mặt hàng sang tên Kế toán chuẩn!`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. POST: TỰ ĐỘNG TẠO HỢP ĐỒNG MUA BÁN KHI CÓ ĐƠN HÀNG / LỆNH XUẤT HÀNG
router.post('/from-order/:orderId', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { orderId } = req.params;

        // Lấy thông tin đơn hàng & Khách hàng
        const orderRes = await client.query(`
            SELECT o.*, 
                   c.full_name as c_fullname, 
                   c.phone as c_phone, 
                   c.address as c_address, 
                   c.vat_company, 
                   c.vat_taxcode, 
                   c.vat_address, 
                   c.vat_email
            FROM orders o
            LEFT JOIN customers c ON o.customer_id = c.id
            WHERE o.id::text = $1 OR o.order_code = $1
        `, [orderId.toString()]);

        if (orderRes.rows.length === 0) {
            throw new Error(`Không tìm thấy đơn hàng #${orderId}`);
        }

        const o = orderRes.rows[0];

        // Kiểm tra: Chỉ khi đơn hàng có lệnh xuất / đã xác nhận mới phát sinh hợp đồng mua bán
        const invalidStatuses = ['CANCELLED', 'DRAFT', 'RETURNED'];
        if (invalidStatuses.includes(o.status)) {
            throw new Error(`Đơn hàng #${o.order_code} đang ở trạng thái "${o.status}". Chỉ khi đơn hàng có lệnh xuất kho hoặc đã xác nhận mới phát sinh Hợp đồng Mua bán!`);
        }

        // Lấy thông tin pháp nhân xuất hóa đơn từ CRM Customers
        let custCompany = o.vat_company || '';
        let custTaxCode = o.vat_taxcode || '';
        let custAddress = o.vat_address || '';
        let custPhone = o.customer_phone || o.c_phone || '';
        let custRep = o.c_fullname || o.customer_name || '';
        let custEmail = o.vat_email || '';

        if (!custCompany || !custTaxCode) {
            let custRes;
            if (o.customer_id) {
                custRes = await client.query('SELECT * FROM customers WHERE id = $1', [o.customer_id]);
            } else if (o.customer_name) {
                custRes = await client.query('SELECT * FROM customers WHERE vat_company ILIKE $1 OR full_name ILIKE $1 OR name ILIKE $1 LIMIT 1', [o.customer_name.trim()]);
            }
            if (custRes && custRes.rows.length > 0) {
                const c = custRes.rows[0];
                custCompany = c.vat_company || c.full_name || c.name || custCompany;
                custTaxCode = c.vat_taxcode || custTaxCode;
                custAddress = c.vat_address || c.address || custAddress;
                custPhone = c.phone || custPhone;
                custRep = c.full_name || c.name || custRep;
                custEmail = c.vat_email || custEmail;
            }
        }

        if (!custCompany) custCompany = o.customer_name || o.c_fullname || 'Khách Hàng Mua Hàng';
        if (!custAddress) custAddress = o.customer_address || o.c_address || '';

        // Lấy danh sách sản phẩm trong đơn hàng kèm mô tả, danh mục và tên kế toán
        const itemsRes = await client.query(`
            SELECT oi.*, 
                   p.accounting_name,
                   p.accounting_code,
                   COALESCE(p.product_name, oi.product_name, 'Sản phẩm') as commercial_product_name,
                   COALESCE(p.sku, oi.sku, '') as sku,
                   COALESCE(p.unit, 'Bộ') as unit,
                   p.description,
                   p.category
            FROM order_items oi
            LEFT JOIN products p ON (oi.product_id = p.id OR (oi.product_id IS NULL AND (oi.sku = p.sku OR oi.product_name = p.product_name)))
            WHERE oi.order_id = $1
            ORDER BY oi.id ASC
        `, [o.id]);

        const items = itemsRes.rows.map((item, idx) => {
            const rawAccounting = (item.accounting_name && String(item.accounting_name).trim()) ? String(item.accounting_name).trim() : '';
            const commercialName = item.commercial_product_name || item.product_name || 'Sản phẩm';
            // Tên hàng hoá trong hợp đồng bán hàng: Lấy tên theo kế toán (accounting_name), nếu không có mới lấy tên thương mại
            const chosenName = rawAccounting || commercialName;

            const detected = detectProductSpecsAndWarranty(commercialName, item.description, item.category, item.sku);
            return {
                stt: idx + 1,
                product_id: item.product_id,
                sku: item.accounting_code || item.sku || '',
                product_name: chosenName,
                accounting_name: rawAccounting,
                commercial_name: commercialName,
                unit: item.unit || 'Bộ',
                quantity: parseFloat(item.quantity || 1),
                price: parseFloat(item.price || 0),
                total_amount: parseFloat(item.quantity || 1) * parseFloat(item.price || 0),
                specs: detected.specs,
                warranty: detected.warranty
            };
        });

        const totalValue = parseFloat(o.total_amount || 0);
        const totalValueText = docSoThanhChu(totalValue);

        // Sinh mã HĐMB chuẩn
        const currentYear = new Date().getFullYear();
        const countRes = await client.query("SELECT COUNT(*) FROM contracts WHERE contract_type = 'MUA_BAN'");
        const seq = String(parseInt(countRes.rows[0].count) + 1).padStart(3, '0');
        const contractCode = `${seq}/HĐMB.SG/${currentYear}`;

        // Thiết lập tiến độ thanh toán 2 đợt chuẩn cho HĐ Mua bán
        const depositAmt = Math.round(totalValue * 0.3);
        const remainAmt = totalValue - depositAmt;
        const paymentTerms = [
            {
                stage: 1,
                name: 'Đợt 1: Tạm ứng ngay sau khi ký HĐ',
                pct: 30,
                amount: depositAmt,
                status: o.paid_amount >= depositAmt ? 'PAID' : 'PENDING',
                note: 'Thanh toán tạm ứng để chuẩn bị hàng hoá xuất kho'
            },
            {
                stage: 2,
                name: 'Đợt 2: Thanh toán phần còn lại khi nhận hàng',
                pct: 70,
                amount: remainAmt,
                status: o.paid_amount >= totalValue ? 'PAID' : 'PENDING',
                note: 'Thanh toán ngay khi giao hàng đầy đủ tại chân công trình/kho Bên A'
            }
        ];

        // Tự động tổng hợp chính sách bảo hành chi tiết từng sản phẩm
        const warrantyBullets = items.map((it, idx) => `• ${idx + 1}. ${it.product_name}: Bảo hành ${it.warranty}${it.specs ? ` (${it.specs})` : ''}`).join('\n');
        const warrantyTerms = `1. CHÍNH SÁCH BẢO HÀNH CHI TIẾT TỪNG THIẾT BỊ:\n${warrantyBullets || '• Bảo hành chính hãng theo tiêu chuẩn của nhà sản xuất.'}\n\n2. ĐIỀU KIỆN & CAM KẾT CHẤT LƯỢNG:\n• Toàn bộ thiết bị mới 100%, có đầy đủ CO, CQ và chứng chỉ chất lượng từ hãng sản xuất.\n• Kích hoạt bảo hành điện tử chính hãng SUNGO, hỗ trợ kỹ thuật và giám sát từ xa 24/7.\n• Đổi mới thiết bị trong trường hợp lỗi kỹ thuật của nhà sản xuất theo chính sách hãng.`;

        const insertRes = await client.query(`
            INSERT INTO contracts (
                contract_type, contract_code, order_id, order_code, 
                customer_id, customer_name, customer_company, customer_taxcode, 
                customer_address, customer_phone, customer_representative, customer_position, 
                project_address, total_value, total_value_text, paid_amount, 
                payment_status, contract_status, items_snapshot, payment_terms, warranty_terms,
                effective_date
            ) VALUES (
                'MUA_BAN', $1, $2, $3, 
                $4, $5, $6, $7, 
                $8, $9, $10, $11, 
                $12, $13, $14, $15, 
                $16, 'DRAFT', $17, $18, $19,
                CURRENT_DATE
            ) RETURNING *
        `, [
            contractCode, o.id, o.order_code,
            o.customer_id || null, custRep, custCompany, custTaxCode,
            custAddress, custPhone, custRep, 'Đại diện',
            custAddress || o.customer_address || '', totalValue, totalValueText, parseFloat(o.paid_amount || 0),
            (parseFloat(o.paid_amount || 0) >= totalValue) ? 'Đã Hoàn Tất' : ((parseFloat(o.paid_amount || 0) > 0) ? 'Đang Thanh Toán' : 'Chờ Đặt Cọc'),
            JSON.stringify(items), JSON.stringify(paymentTerms), warrantyTerms
        ]);

        await client.query('COMMIT');
        res.status(201).json({
            success: true,
            message: `✅ Đã tự động tạo Hợp đồng Mua bán #${contractCode} từ Đơn hàng ${o.order_code}!`,
            data: insertRes.rows[0]
        });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// 4. POST: TẠO HỢP ĐỒNG MỚI (MUA BÁN, THI CÔNG, NGUYÊN TẮC)
router.post('/', async (req, res) => {
    try {
        const {
            contract_type, contract_code, order_id, order_code,
            customer_id, customer_name, customer_company, customer_taxcode,
            customer_address, customer_phone, customer_representative, customer_position,
            project_address, total_value, payment_terms, items_snapshot, warranty_terms,
            effective_date, expiry_date, custom_clauses
        } = req.body;

        const type = contract_type || 'MUA_BAN';
        const currentYear = new Date().getFullYear();
        
        let autoCode = contract_code;
        if (!autoCode || autoCode.trim() === '') {
            const countRes = await pool.query("SELECT COUNT(*) FROM contracts WHERE contract_type = $1", [type]);
            const seq = String(parseInt(countRes.rows[0].count) + 1).padStart(3, '0');
            if (type === 'MUA_BAN') autoCode = `${seq}/HĐMB.SG/${currentYear}`;
            else if (type === 'THI_CONG') autoCode = `${seq}/HĐTC/SUNGO/${currentYear}`;
            else autoCode = `${seq}/HĐNT/SUNGO/${currentYear}`;
        }

        const totalVal = parseFloat(total_value || 0);
        const totalValText = docSoThanhChu(totalVal);

        // Đảm bảo items_snapshot có đầy đủ specs và warranty
        let finalItems = Array.isArray(items_snapshot) ? items_snapshot : [];
        finalItems = finalItems.map((it, idx) => {
            const detected = detectProductSpecsAndWarranty(it.product_name, it.description, it.category, it.sku);
            return {
                ...it,
                stt: idx + 1,
                specs: it.specs || detected.specs,
                warranty: it.warranty || detected.warranty
            };
        });

        // Chuẩn bị payment terms mặc định theo loại
        let finalTerms = payment_terms || [];
        if (Array.isArray(finalTerms) && finalTerms.length === 0) {
            if (type === 'THI_CONG') {
                // Mặc định 4 đợt chặt chẽ cho HĐ Thi Công
                finalTerms = [
                    { stage: 1, name: 'Đợt 1: Tạm ứng khi ký kết HĐ', pct: 30, amount: Math.round(totalVal * 0.3), status: 'PENDING', note: 'Xuất HĐ VAT trong ngày & chuẩn bị vật tư' },
                    { stage: 2, name: 'Đợt 2: Tập kết vật tư tại công trình', pct: 40, amount: Math.round(totalVal * 0.4), status: 'PENDING', note: 'Vật tư tấm pin, Inverter, khung giá đỡ đến chân công trình' },
                    { stage: 3, name: 'Đợt 3: Hoàn thành lắp đặt, đóng điện & chạy thử', pct: 20, amount: Math.round(totalVal * 0.2), status: 'PENDING', note: 'Hệ thống phát điện hòa lưới ổn định' },
                    { stage: 4, name: 'Đợt 4: Nghiệm thu bàn giao & Kích hoạt bảo hành', pct: 10, amount: totalVal - (Math.round(totalVal * 0.3) + Math.round(totalVal * 0.4) + Math.round(totalVal * 0.2)), status: 'PENDING', note: 'Bàn giao hồ sơ hoàn công và mã bảo hành điện tử' }
                ];
            } else if (type === 'MUA_BAN') {
                finalTerms = [
                    { stage: 1, name: 'Đợt 1: Tạm ứng khi ký HĐ', pct: 30, amount: Math.round(totalVal * 0.3), status: 'PENDING', note: 'Thanh toán tạm ứng chuẩn bị hàng' },
                    { stage: 2, name: 'Đợt 2: Thanh toán khi giao hàng', pct: 70, amount: totalVal - Math.round(totalVal * 0.3), status: 'PENDING', note: 'Thanh toán ngay khi giao nhận hàng' }
                ];
            } else {
                // HỢP ĐỒNG NGUYÊN TẮC: KHÔNG CÓ TIẾN ĐỘ THANH TOÁN (100% trước khi giao từng đợt)
                finalTerms = [];
            }
        }

        const safeEffDate = (effective_date && String(effective_date).trim()) ? String(effective_date).trim() : new Date().toISOString().slice(0, 10);
        const safeExpDate = (expiry_date && String(expiry_date).trim()) ? String(expiry_date).trim() : (type === 'NGUYEN_TAC' ? `${currentYear}-12-31` : null);

        const insertRes = await pool.query(`
            INSERT INTO contracts (
                contract_type, contract_code, order_id, order_code, 
                customer_id, customer_name, customer_company, customer_taxcode, 
                customer_address, customer_phone, customer_representative, customer_position, 
                project_address, total_value, total_value_text, paid_amount, 
                payment_status, contract_status, items_snapshot, payment_terms, warranty_terms,
                effective_date, expiry_date, custom_clauses
            ) VALUES (
                $1, $2, $3, $4, 
                $5, $6, $7, $8, 
                $9, $10, $11, $12, 
                $13, $14, $15, 0, 
                'Chờ Ký', 'DRAFT', $16, $17, $18,
                $19, $20, $21
            ) RETURNING *
        `, [
            type, autoCode, order_id || null, order_code || null,
            customer_id || null, customer_name || '', customer_company || customer_name || '', customer_taxcode || '',
            customer_address || '', customer_phone || '', customer_representative || customer_name || '', customer_position || 'Giám Đốc',
            project_address || customer_address || '', totalVal, totalValText,
            JSON.stringify(finalItems), JSON.stringify(finalTerms), warranty_terms || '',
            safeEffDate,
            safeExpDate,
            custom_clauses || ''
        ]);

        res.status(201).json({
            success: true,
            message: `✅ Đã tạo thành công hợp đồng #${autoCode}!`,
            data: insertRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5. PUT: CẬP NHẬT THÔNG TIN HỢP ĐỒNG (Chỉnh sửa điều khoản, sản phẩm, thông số bảo hành, tiến độ)
router.put('/:id', async (req, res) => {
    try {
        const {
            contract_type, contract_code,
            customer_name, customer_company, customer_taxcode, customer_address,
            customer_phone, customer_representative, customer_position, project_address,
            total_value, items_snapshot, payment_terms, warranty_terms, custom_clauses,
            effective_date, expiry_date, reset_signature
        } = req.body;

        const totalVal = parseFloat(total_value || 0);
        const totalValText = docSoThanhChu(totalVal);

        // Đảm bảo items_snapshot có specs & warranty
        let finalItems = items_snapshot;
        if (Array.isArray(finalItems)) {
            finalItems = finalItems.map((it, idx) => {
                const detected = detectProductSpecsAndWarranty(it.product_name, it.description, it.category, it.sku);
                return {
                    ...it,
                    stt: idx + 1,
                    specs: it.specs || detected.specs,
                    warranty: it.warranty || detected.warranty
                };
            });
        }

        let resetSql = '';
        if (reset_signature) {
            resetSql = `,
                e_signature_a = NULL,
                e_signature_b = NULL,
                digital_stamp_a = NULL,
                digital_stamp_b = NULL,
                contract_status = 'DRAFT'
            `;
        }

        const safeEffDate = (effective_date && String(effective_date).trim()) ? String(effective_date).trim() : null;
        const safeExpDate = (expiry_date && String(expiry_date).trim()) ? String(expiry_date).trim() : null;

        const updateRes = await pool.query(`
            UPDATE contracts SET
                contract_type = COALESCE($1, contract_type),
                contract_code = COALESCE($2, contract_code),
                customer_name = COALESCE($3, customer_name),
                customer_company = COALESCE($4, customer_company),
                customer_taxcode = COALESCE($5, customer_taxcode),
                customer_address = COALESCE($6, customer_address),
                customer_phone = COALESCE($7, customer_phone),
                customer_representative = COALESCE($8, customer_representative),
                customer_position = COALESCE($9, customer_position),
                project_address = COALESCE($10, project_address),
                total_value = COALESCE($11, total_value),
                total_value_text = $12,
                items_snapshot = COALESCE($13, items_snapshot),
                payment_terms = COALESCE($14, payment_terms),
                warranty_terms = COALESCE($15, warranty_terms),
                custom_clauses = COALESCE($16, custom_clauses),
                effective_date = CASE WHEN $17::text IS NOT NULL AND $17::text != '' THEN $17::date ELSE effective_date END,
                expiry_date = CASE WHEN $18::text IS NOT NULL AND $18::text != '' THEN $18::date ELSE expiry_date END,
                updated_at = CURRENT_TIMESTAMP
                ${resetSql}
            WHERE id = $19
            RETURNING *
        `, [
            contract_type || null, contract_code || null,
            customer_name, customer_company, customer_taxcode, customer_address,
            customer_phone, customer_representative, customer_position, project_address,
            totalVal, totalValText,
            finalItems ? JSON.stringify(finalItems) : null,
            payment_terms ? JSON.stringify(payment_terms) : null,
            warranty_terms, custom_clauses,
            safeEffDate, safeExpDate,
            req.params.id
        ]);

        if (updateRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });
        res.json({
            success: true,
            message: reset_signature ? '✅ Đã cập nhật hợp đồng và đặt lại trạng thái để khách hàng ký lại!' : '✅ Đã cập nhật hợp đồng thành công!',
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6. POST: KÝ ĐIỆN TỬ (BÊN A HOẶC BÊN B)
router.post('/:id/sign-e-sig', async (req, res) => {
    try {
        const { party, signature_base64 } = req.body; // party: 'A' hoặc 'B'
        if (!signature_base64) return res.status(400).json({ success: false, error: 'Thiếu dữ liệu chữ ký' });

        const col = party === 'B' ? 'e_signature_b' : 'e_signature_a';
        const updateRes = await pool.query(`
            UPDATE contracts 
            SET ${col} = $1,
                contract_status = CASE WHEN contract_status = 'DRAFT' THEN 'SIGNED' ELSE contract_status END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `, [signature_base64, req.params.id]);

        res.json({ success: true, message: `✅ Đã lưu chữ ký điện tử Bên ${party} thành công!`, data: updateRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7c. POST: KẾ TOÁN TRƯỞNG THỰC HIỆN ĐỐI SOÁT & LÊN LỆNH TRÌNH GIÁM ĐỐC KÝ SỐ
router.post('/:id/submit-for-approval', async (req, res) => {
    try {
        const { prepared_by, prepared_note, ktt_pin } = req.body;
        const contractRes = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const contract = contractRes.rows[0];
        const timestamp = new Date().toISOString();

        const signingRequest = {
            prepared_by: prepared_by || 'KẾ TOÁN LẬP HỢP ĐỒNG',
            prepared_role: 'KẾ TOÁN VIÊN',
            prepared_at: timestamp,
            prepared_note: prepared_note || 'Đã kiểm tra đối soát hồ sơ VAT trong CRM, bảng giá và các đợt giải ngân. Kính trình Giám đốc phê duyệt ban hành.',
            status: 'PENDING_DIRECTOR'
        };

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET contract_status = 'PENDING_DIRECTOR_APPROVAL',
                signing_request = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `, [JSON.stringify(signingRequest), req.params.id]);

        res.json({
            success: true,
            message: `✅ Kế toán đã gửi hồ sơ trình ký thành công! Hợp đồng #${contract.contract_code} đang chờ Giám Đốc ĐỖ MINH TRÍ phê duyệt ban hành.`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7d. POST: GIÁM ĐỐC PHÊ DUYỆT & ĐÓNG DẤU CHỮ KÝ SỐ DOANH NGHIỆP SUNGO (CHỊU TRÁCH NHIỆM HOÀN TOÀN)
router.post('/:id/digital-stamp', async (req, res) => {
    try {
        const { director_name, approval_note, director_pin, signing_type } = req.body;

        const contractRes = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const contract = contractRes.rows[0];

        // Lấy cấu hình chứng thư số mới nhất
        const certRes = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'digital_cert_config'");
        let certConfig = {
            company_name: 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
            tax_code: '0315614349',
            representative: 'ÔNG ĐỖ MINH TRÍ',
            position: 'Giám Đốc',
            ca_provider: 'NewCA',
            cert_serial: '',
            signing_method: 'USB Token Chuyên Dụng',
            stamp_type: 'VECTOR_STAMP',
            stamp_image_url: '',
            director_pin: '123456'
        };

        if (certRes.rows.length > 0 && certRes.rows[0].setting_value) {
            try { certConfig = { ...certConfig, ...JSON.parse(certRes.rows[0].setting_value) }; } catch(e) {}
        }

        // 1. KIỂM TRA MÃ PIN PHÊ DUYỆT CỦA GIÁM ĐỐC
        const inputPin = (director_pin || '').trim();
        const expectedPin = (certConfig.director_pin || '123456').trim();
        if (!inputPin) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Mã PIN Phê Duyệt của Giám Đốc!' });
        }
        if (inputPin !== expectedPin) {
            return res.status(400).json({ success: false, error: 'Mã PIN phê duyệt của Giám Đốc không chính xác! Vui lòng thử lại.' });
        }

        // Lấy thông tin lệnh trình ký của Kế toán nếu có
        let signingRequest = {};
        if (contract.signing_request) {
            try {
                signingRequest = typeof contract.signing_request === 'string' ? JSON.parse(contract.signing_request) : contract.signing_request;
            } catch(e) {}
        }

        const timestamp = new Date().toISOString();
        const finalDirector = (director_name || certConfig.representative || 'ÔNG ĐỖ MINH TRÍ').toUpperCase();
        const signerPos = (certConfig.position || 'Giám Đốc').trim();
        const signerTitle = `${finalDirector} - ${signerPos}`.toUpperCase();

        const hashInput = `${contract.contract_code}-${contract.total_value}-${contract.customer_company}-${certConfig.tax_code}-${finalDirector}-${timestamp}`;
        const hash = crypto.createHash('sha256').update(hashInput).digest('hex').toUpperCase();

        const isUsbToken = signing_type === 'USB_TOKEN';
        const finalSigningType = isUsbToken ? 'USB_TOKEN' : 'INTERNAL_APPROVAL';
        // Quy trình chuẩn SUNGO: Giám đốc duyệt điện tử nội bộ -> chuyển trạng thái cho Kế Toán Trưởng ký USB Token NewCA
        const nextStatus = isUsbToken ? 'SIGNED' : 'PENDING_KTT_SIGN';

        const digitalStamp = {
            company: certConfig.company_name,
            tax_code: certConfig.tax_code,
            signer: signerTitle,
            prepared_by: signingRequest.prepared_by || 'KẾ TOÁN VIÊN',
            prepared_role: 'KẾ TOÁN VIÊN (NGƯỜI LẬP HỢP ĐỒNG)',
            prepared_at: signingRequest.prepared_at || timestamp,
            prepared_note: signingRequest.prepared_note || 'Đã đối soát hồ sơ VAT trong CRM và danh mục đơn giá',
            approved_by: finalDirector,
            approved_role: 'GIÁM ĐỐC (NGƯỜI PHÊ DUYỆT & CHỊU TRÁCH NHIỆM PHÁP LÝ HOÀN TOÀN)',
            approval_note: approval_note || 'Ban Giám Đốc phê duyệt ban hành và chịu trách nhiệm pháp lý hoàn toàn',
            approved_at: timestamp,
            signing_type: finalSigningType,
            certificate_serial: certConfig.cert_serial || null,
            certificate_authority: isUsbToken ? `${certConfig.ca_provider} Certified` : 'SUNGO Internal e-Approval',
            signing_method: isUsbToken ? `USB Token Chuyên Dụng (${certConfig.ca_provider})` : 'Phê Duyệt Điện Tử Nội Bộ ERP',
            stamp_type: certConfig.stamp_type,
            stamp_image_url: certConfig.stamp_image_url || '',
            signed_at: timestamp,
            hash: hash,
            is_valid: true
        };

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET digital_stamp_b = $1,
                contract_status = $2,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            RETURNING *
        `, [JSON.stringify(digitalStamp), nextStatus, req.params.id]);

        res.json({
            success: true,
            message: isUsbToken 
                ? `✅ Đã hoàn tất ký số USB Token (${certConfig.ca_provider}) thành công!` 
                : `✅ Giám Đốc (${finalDirector}) đã phê duyệt ban hành! Hợp đồng đã chuyển tiếp cho Kế Toán Trưởng để cắm USB Token NewCA ký số.`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7e. POST: GIÁM ĐỐC TỪ CHỐI / YÊU CẦU KẾ TOÁN CHỈNH SỬA LẠI
router.post('/:id/director-reject', async (req, res) => {
    try {
        const { reject_reason, director_name } = req.body;
        const contractRes = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const contract = contractRes.rows[0];
        let signingRequest = {};
        if (contract.signing_request) {
            try { signingRequest = typeof contract.signing_request === 'string' ? JSON.parse(contract.signing_request) : contract.signing_request; } catch(e) {}
        }

        signingRequest.status = 'REJECTED';
        signingRequest.rejected_by = director_name || 'GIÁM ĐỐC ĐỖ MINH TRÍ';
        signingRequest.rejected_at = new Date().toISOString();
        signingRequest.reject_reason = reject_reason || 'Yêu cầu kiểm tra đối soát lại thông tin hóa đơn VAT và giá bán.';

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET contract_status = 'DRAFT',
                signing_request = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `, [JSON.stringify(signingRequest), req.params.id]);

        res.json({
            success: true,
            message: `✅ Đã trả hồ sơ hợp đồng #${contract.contract_code} về cho Kế toán chỉnh sửa lại theo chỉ đạo của Giám Đốc!`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7e-2. POST: GIÁM ĐỐC TỪ CHỐI / HỦY BAN HÀNH HỢP ĐỒNG
router.post('/:id/director-cancel', async (req, res) => {
    try {
        const contractRes = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET contract_status = 'REJECTED',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING *
        `, [req.params.id]);

        res.json({
            success: true,
            message: `✅ Giám Đốc đã từ chối ban hành hợp đồng #${contractRes.rows[0].contract_code}!`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7e-3. POST: KẾ TOÁN TRƯỞNG KÝ SỐ USB TOKEN NEWCA (HOÀN TẤT PHÁP LÝ CA)
router.post('/:id/ktt-sign-token', async (req, res) => {
    try {
        const { ktt_name, ktt_note, ca_provider } = req.body;
        const contractRes = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const contract = contractRes.rows[0];
        const timestamp = new Date().toISOString();
        const finalKtt = (ktt_name || 'KẾ TOÁN TRƯỞNG SUNGO').toUpperCase();
        const finalCa = ca_provider || 'NewCA';

        let digitalStamp = {};
        if (contract.digital_stamp_b) {
            try { digitalStamp = typeof contract.digital_stamp_b === 'string' ? JSON.parse(contract.digital_stamp_b) : contract.digital_stamp_b; } catch(e) {}
        }

        digitalStamp.ktt_signed = {
            signer: finalKtt,
            role: 'KẾ TOÁN TRƯỞNG (NGƯỜI QUẢN LÝ & KÝ SỐ USB TOKEN)',
            signed_at: timestamp,
            ca_provider: finalCa,
            certificate_authority: `${finalCa} Certified`,
            note: ktt_note || 'Kế toán trưởng đã đối soát và ký số phần cứng USB Token NewCA hoàn tất.'
        };
        digitalStamp.is_valid = true;
        digitalStamp.signing_method = `USB Token Chuyên Dụng (${finalCa})`;
        digitalStamp.certificate_authority = `${finalCa} Certified`;

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET digital_stamp_b = $1,
                contract_status = 'SIGNED',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
        `, [JSON.stringify(digitalStamp), req.params.id]);

        res.json({
            success: true,
            message: `✅ Kế Toán Trưởng (${finalKtt}) đã ký số USB Token (${finalCa}) thành công! Hợp đồng #${contract.contract_code} đã hoàn tất 100% quy trình pháp lý.`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7f. POST: THU HỒI / HỦY CHỮ KÝ SỐ ĐỂ CHỈNH SỬA LẠI HỢP ĐỒNG
router.post('/:id/revoke-stamp', async (req, res) => {
    try {
        const { revoke_reason, revoked_by } = req.body;
        const contractRes = await pool.query(`SELECT * FROM contracts WHERE id = $1`, [req.params.id]);
        if (contractRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng' });

        const contract = contractRes.rows[0];
        if (!contract.digital_stamp_b) {
            return res.status(400).json({ success: false, error: 'Hợp đồng này chưa đóng dấu chữ ký số!' });
        }

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET digital_stamp_b = NULL,
                contract_status = 'DRAFT',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING *
        `, [req.params.id]);

        res.json({
            success: true,
            message: `✅ Đã thu hồi chữ ký số thành công. Hợp đồng #${contract.contract_code} đã chuyển về trạng thái Dự Thảo để Kế toán trưởng chỉnh sửa!`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8. POST: THU TIỀN THEO TIẾN ĐỘ HỢP ĐỒNG (KIỂM SOÁT TIẾN ĐỘ THANH TOÁN CHẶT CHẼ)
router.post('/:id/pay', upload.single('proof_file'), async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id } = req.params;
        const amount = parseFloat(req.body.amount || 0);
        const stageIndex = parseInt(req.body.stage_index || 1);
        const paymentMethod = req.body.payment_method || 'Chuyển Khoản';
        const note = req.body.note || '';
        const vatInvoiceNo = req.body.vat_invoice_no || '';
        let proofUrl = null;
        if (req.file) {
            const uploadRes = await googleDriveService.uploadFile({
                buffer: req.file.buffer,
                originalname: req.file.originalname,
                mimetype: req.file.mimetype,
                subfolder: 'contracts'
            });
            proofUrl = uploadRes.url;
        }

        if (amount <= 0) throw new Error('Số tiền thanh toán phải lớn hơn 0');

        const contractRes = await client.query(`SELECT * FROM contracts WHERE id = $1`, [id]);
        if (contractRes.rows.length === 0) throw new Error('Không tìm thấy Hợp đồng');
        const contract = contractRes.rows[0];

        // 1. Lưu bản ghi thanh toán
        await client.query(`
            INSERT INTO contract_payments (contract_id, amount, payment_method, proof_url, vat_invoice_no, stage_index, note)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [id, amount, paymentMethod, proofUrl, vatInvoiceNo, stageIndex, note]);

        // 2. Cập nhật tiến độ thanh toán payment_terms JSONB
        let terms = contract.payment_terms || [];
        if (typeof terms === 'string') {
            try { terms = JSON.parse(terms); } catch(e) { terms = []; }
        }

        const targetStage = terms.find(t => t.stage === stageIndex);
        if (targetStage) {
            targetStage.status = 'PAID';
            targetStage.paid_at = new Date().toISOString();
            if (vatInvoiceNo) targetStage.vat_invoice_no = vatInvoiceNo;
        }

        const newPaid = parseFloat(contract.paid_amount || 0) + amount;
        const totalVal = parseFloat(contract.total_value || 0);

        let newPaymentStatus = 'Đang Thanh Toán';
        if (newPaid >= totalVal) {
            newPaymentStatus = 'Đã Hoàn Tất';
        } else if (newPaid > 0) {
            newPaymentStatus = 'Đang Thanh Toán';
        } else {
            newPaymentStatus = 'Chờ Đặt Cọc';
        }

        await client.query(`
            UPDATE contracts 
            SET paid_amount = $1, 
                payment_status = $2, 
                payment_terms = $3,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $4
        `, [newPaid, newPaymentStatus, JSON.stringify(terms), id]);

        // 3. Tự động đồng bộ sang Sổ Quỹ (cash_transactions)
        try {
            const receiptCode = 'PT-HĐ-' + Date.now().toString().slice(-6);
            await client.query(`
                INSERT INTO cash_transactions (code, type, target_name, amount, payment_method, notes, category, cost_type, tax_status)
                VALUES ($1, 'THU', $2, $3, $4, $5, 'Thu tiền hợp đồng / công trình', 'SALES', 'KHONG_AP_DUNG')
            `, [
                receiptCode,
                contract.customer_company || contract.customer_name,
                amount,
                paymentMethod,
                `Thu tiền tiến độ Đợt ${stageIndex} HĐ ${contract.contract_code}: ${note || ''}`
            ]);
        } catch (cashErr) {
            console.error("Lỗi đồng bộ Sổ Quỹ từ Hợp đồng:", cashErr.message);
        }

        await client.query('COMMIT');
        res.json({
            success: true,
            message: `✅ Đã ghi nhận thu tiền Đợt ${stageIndex} (${new Intl.NumberFormat('vi-VN').format(amount)} đ) và cập nhật tiến độ hợp đồng!`,
            paid_amount: newPaid,
            payment_status: newPaymentStatus
        });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// 9. POST: TẢI FILE HỢP ĐỒNG ĐÃ KÝ (HỢP ĐỒNG GIẤY SCAN / PDF KÝ NGOÀI)
router.post('/:id/upload-signed-file', upload.single('signed_file'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false, error: 'Vui lòng chọn file hợp đồng đã ký (PDF hoặc Ảnh scan)!' });
        
        const uploadResult = await googleDriveService.uploadFile({
            buffer: req.file.buffer,
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            subfolder: 'contracts'
        });

        const fileUrl = uploadResult.url;
        const fileName = req.file.originalname;

        const updateRes = await pool.query(`
            UPDATE contracts 
            SET signed_file_url = $1,
                signed_file_name = $2,
                signed_file_uploaded_at = CURRENT_TIMESTAMP,
                contract_status = CASE 
                    WHEN contract_status = 'PENDING_KTT_SIGN' THEN 'SIGNED' 
                    ELSE contract_status 
                END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            RETURNING *
        `, [fileUrl, fileName, req.params.id]);

        if (updateRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng!' });

        res.json({
            success: true,
            message: `✅ Đã tải và lưu trữ file hợp đồng đã ký (${fileName}) thành công!`,
            file_url: fileUrl,
            storage: uploadResult.storage,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 10. DELETE: GỠ FILE HỢP ĐỒNG ĐÃ KÝ
router.delete('/:id/remove-signed-file', async (req, res) => {
    try {
        const updateRes = await pool.query(`
            UPDATE contracts 
            SET signed_file_url = NULL,
                signed_file_name = NULL,
                signed_file_uploaded_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING *
        `, [req.params.id]);

        res.json({
            success: true,
            message: `✅ Đã gỡ file hợp đồng đính kèm thành công!`,
            data: updateRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 11. DELETE: XÓA HỢP ĐỒNG (ADMIN DỌN DẸP HỢP ĐỒNG RÁC)
router.delete('/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id)) {
            return res.status(400).json({ success: false, error: 'Mã hợp đồng không hợp lệ' });
        }
        await pool.query(`DELETE FROM contract_payments WHERE contract_id = $1`, [id]);
        const result = await pool.query(`DELETE FROM contracts WHERE id = $1 RETURNING id, contract_code`, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hợp đồng hoặc đã bị xóa trước đó' });
        }
        res.json({ success: true, message: `✅ Đã xóa vĩnh viễn hợp đồng #${result.rows[0].contract_code || id}!` });
    } catch (err) {
        console.error("DELETE contract error:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.detectProductSpecsAndWarranty = detectProductSpecsAndWarranty;
router.docSoThanhChu = docSoThanhChu;

module.exports = router;



