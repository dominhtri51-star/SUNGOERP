/**
 * SUNGO Shop — Cổng Nhà Thầu & Link Thi Công Nhanh (Tách biệt tuyệt đối khỏi SUNGO ERP)
 *
 * Mounted inside api/portal.route.js:
 *  - /api/portal/contractor/*  (Tài khoản Nhà Thầu đăng ký, đăng nhập, xem Sàn Dự Án toàn quốc, thi công & nghiệm thu)
 *  - /api/portal/field/*       (Link công trình + PIN dùng nhanh cho thợ thời vụ gửi qua Zalo)
 *
 * Bảo mật:
 *  - Dùng chung PORTAL_JWT_SECRET + audience 'sungo-portal' (khác hoàn toàn ERP JWT_SECRET)
 *  - Không bao giờ động tới bảng `users` nội bộ ERP
 *  - Allowlist dữ liệu nghiêm ngặt: không bao giờ lộ giá hợp đồng, giá vốn, BOQ, lợi nhuận, hay dữ liệu công ty khác
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const pool = require('../config/database');
const googleDriveService = require('../services/googleDrive.service');
const svc = require('../services/contractorPortal.service');

const IMAGE_UPLOAD_MAX = 12 * 1024 * 1024;
const ALLOWED_IMG_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
const imgUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: IMAGE_UPLOAD_MAX, files: 1 }
}).single('image');

function parseUploadImage(req, res) {
    return new Promise((resolve, reject) => {
        imgUpload(req, res, (err) => {
            if (err) {
                if (err.code === 'LIMIT_FILE_SIZE') return reject(Object.assign(new Error('Ảnh quá lớn (tối đa 12MB).'), { status: 413 }));
                return reject(Object.assign(new Error('Không thể đọc file ảnh tải lên.'), { status: 400 }));
            }
            const f = req.file;
            if (!f) return reject(Object.assign(new Error('Vui lòng chọn ảnh để tải lên.'), { status: 400 }));
            const ext = String(f.originalname || '').toLowerCase().split('.').pop();
            if (!ALLOWED_IMG_EXT.has(ext) || !/^image\//i.test(String(f.mimetype || ''))) {
                return reject(Object.assign(new Error('Chỉ chấp nhận định dạng ảnh (JPG, PNG, WEBP, HEIC).'), { status: 400 }));
            }
            resolve(f);
        });
    });
}

async function loadCompanyNameMap() {
    const map = { HQ: 'SUNGO Hội Sở' };
    try {
        const hq = pool && pool.hq ? pool.hq : pool;
        if (hq && typeof hq.query === 'function') {
            const r = await hq.query('SELECT code, name, short_name FROM companies');
            for (const row of (r.rows || [])) {
                const c = String(row.code || '').toUpperCase().trim();
                if (c) map[c] = row.short_name || row.name || c;
            }
        }
    } catch (_) {}
    return map;
}

function notifyErpStaff(payload) {
    try {
        const notificationService = require('../services/notification.service');
        notificationService.createNotification(payload);
    } catch (e) {
        console.warn('[ContractorPortal] Notify warning:', e.message);
    }
}

function createContractorPortalRouters({ PORTAL_JWT_SECRET, PORTAL_JWT_AUDIENCE, JWT_EXPIRES_IN, loadPortalCustomer, rateLimit, clientIp, str }) {
    const contractorRouter = express.Router();
    const fieldRouter = express.Router();

    function signContractorToken(team) {
        return jwt.sign(
            { type: 'contractor', team_id: Number(team.id), tv: Number(team.portal_token_version) || 1 },
            PORTAL_JWT_SECRET,
            { expiresIn: JWT_EXPIRES_IN || '30d', audience: PORTAL_JWT_AUDIENCE, algorithm: 'HS256' }
        );
    }

    /**
     * Resolve contractor identity from Authorization Bearer token.
     * Supports BOTH:
     *   1. Dedicated contractor JWT (`type: 'contractor'`, `team_id`, `tv`)
     *   2. Active SUNGO Shop customer JWT (`type: 'customer'`) linked by portal_customer_id or matching phone!
     */
    async function resolveContractorSession(req) {
        const authHeader = req.headers['authorization'] || '';
        if (!authHeader.startsWith('Bearer ')) return { team: null, customer: null, authMode: null };
        const token = authHeader.slice(7).trim();
        if (!token) return { team: null, customer: null, authMode: null };

        let decoded;
        try {
            decoded = jwt.verify(token, PORTAL_JWT_SECRET, { audience: PORTAL_JWT_AUDIENCE, algorithms: ['HS256'] });
        } catch (_) {
            return { team: null, customer: null, authMode: null };
        }

        if (decoded && decoded.type === 'contractor' && decoded.team_id) {
            const teams = svc.readJSON(svc.teamsFile);
            const team = teams.find(t => Number(t.id) === Number(decoded.team_id));
            if (!team) return { team: null, customer: null, authMode: null };
            if (Number(team.portal_token_version || 1) !== Number(decoded.tv || 1)) {
                return { team: null, customer: null, authMode: null, revoked: true };
            }
            return { team, customer: null, authMode: 'contractor' };
        }

        if (decoded && decoded.type === 'customer' && decoded.id) {
            const customer = await loadPortalCustomer(req);
            if (!customer) return { team: null, customer: null, authMode: null };
            const team = svc.findTeamForCustomer(customer);
            return { team, customer, authMode: 'customer' };
        }

        return { team: null, customer: null, authMode: null };
    }

    /** Middleware: Require active & approved contractor */
    async function requireActiveContractor(req, res, next) {
        try {
            const sess = await resolveContractorSession(req);
            if (!sess.team) {
                return res.status(401).json({
                    success: false,
                    code: sess.revoked ? 'SESSION_REVOKED' : 'UNAUTHORIZED',
                    message: sess.revoked
                        ? 'Phiên đăng nhập Nhà Thầu đã bị thu hồi hoặc hết hiệu lực. Vui lòng liên hệ SUNGO.'
                        : 'Vui lòng đăng nhập tài khoản Nhà Thầu SUNGO để tiếp tục.'
                });
            }
            const st = String(sess.team.status || 'ACTIVE').toUpperCase();
            if (st === 'PENDING_APPROVAL') {
                return res.status(403).json({
                    success: false,
                    code: 'PENDING_APPROVAL',
                    message: 'Hồ sơ Đội Thầu của bạn đang chờ SUNGO duyệt. Sau khi duyệt bạn sẽ xem được Sàn Dự Án.'
                });
            }
            if (st !== 'ACTIVE' || sess.team.portal_enabled === false) {
                return res.status(403).json({
                    success: false,
                    code: 'CONTRACTOR_SUSPENDED',
                    message: 'Tài khoản Nhà Thầu đang tạm ngưng hoặc đã khóa quyền truy cập. Vui lòng liên hệ SUNGO.'
                });
            }
            req.contractor = sess.team;
            req.contractorCustomer = sess.customer;
            req.contractorAuthMode = sess.authMode;
            next();
        } catch (err) {
            res.status(500).json({ success: false, message: 'Lỗi xác thực Nhà Thầu.' });
        }
    }

    // =========================================================================
    // 1. ĐĂNG KÝ / ĐĂNG NHẬP / KÍCH HOẠT TÀI KHOẢN NHÀ THẦU
    // =========================================================================

    /** POST /api/portal/contractor/register — Nhà thầu tự đăng ký trên SUNGO Shop -> chờ duyệt */
    contractorRouter.post('/register', async (req, res) => {
        try {
            if (!rateLimit('c-reg:' + clientIp(req), 12, 15 * 60 * 1000)) {
                return res.status(429).json({ success: false, message: 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.' });
            }
            const b = req.body || {};
            const name = str(b.name, 140);
            const leader = str(b.leader, 100);
            const phone = str(b.phone, 30);
            const email = str(b.email, 120);
            const coverageAreas = str(b.coverage_areas, 250);
            const skills = str(b.skills, 350);
            const bankInfo = str(b.bank_info, 200);
            const type = ['CONSTRUCTION', 'SUPERVISOR', 'SUPPLIER'].includes(String(b.type || '').toUpperCase())
                ? String(b.type).toUpperCase()
                : 'CONSTRUCTION';
            const memberCount = Math.min(200, Math.max(1, parseInt(b.member_count, 10) || 4));
            const unitPrice = Math.max(0, Math.round(parseFloat(b.unit_price_per_kwp) || 0));
            const password = String(b.password || '');

            if (!name || !leader || !phone) {
                return res.status(400).json({ success: false, message: 'Vui lòng điền đầy đủ Tên đội, Đội trưởng và Số điện thoại!' });
            }
            if (svc.normalizePhoneDigits(phone).length < 9) {
                return res.status(400).json({ success: false, message: 'Số điện thoại không hợp lệ!' });
            }

            // If user is already logged in as a SUNGO Shop customer, password is optional (links to customer account)
            const curSess = await resolveContractorSession(req);
            const linkedCustomer = curSess.customer || null;
            if (!linkedCustomer && password.length < 6) {
                return res.status(400).json({ success: false, message: 'Vui lòng đặt mật khẩu tối thiểu 6 ký tự để đăng nhập Cổng Nhà Thầu.' });
            }

            const existing = svc.findTeamByPhone(phone);
            if (existing) {
                const st = String(existing.status || 'ACTIVE').toUpperCase();
                if (st === 'PENDING_APPROVAL') {
                    return res.status(409).json({ success: false, pending: true, message: 'Số điện thoại này đã gửi hồ sơ đăng ký và đang chờ SUNGO duyệt!' });
                }
                if (st === 'ACTIVE') {
                    return res.status(409).json({ success: false, message: 'Số điện thoại này đã có hồ sơ Nhà Thầu trên hệ thống. Vui lòng đăng nhập hoặc liên hệ SUNGO để cấp lại mật khẩu.' });
                }
                return res.status(403).json({ success: false, message: 'Hồ sơ của số điện thoại này hiện đang tạm ngưng. Vui lòng liên hệ SUNGO.' });
            }

            const teams = svc.readJSON(svc.teamsFile);
            const newId = teams.length > 0 ? Math.max(...teams.map(d => Number(d.id) || 0)) + 1 : 1;
            const passHash = password.length >= 6 ? await bcrypt.hash(password, 10) : null;

            const newTeam = {
                id: newId,
                company_code: 'HQ',
                code: 'TEAM-' + String(newId).padStart(2, '0'),
                name,
                type,
                leader,
                phone,
                email: email || (linkedCustomer ? (linkedCustomer.email || '') : ''),
                coverage_areas: coverageAreas || 'Toàn quốc',
                member_count: memberCount,
                unit_price_per_kwp: unitPrice,
                rating_avg: 5.0,
                total_projects_done: 0,
                skills: skills || 'Thi công hệ thống điện mặt trời Hybrid / On-grid',
                bank_info: bankInfo,
                internal_note: '',
                status: 'PENDING_APPROVAL',
                registration_source: 'SHOP_SELF_REGISTER',
                portal_enabled: true,
                portal_customer_id: linkedCustomer ? Number(linkedCustomer.id) : null,
                portal_password_hash: passHash,
                portal_token_version: 1,
                created_at: new Date().toISOString()
            };

            teams.push(newTeam);
            svc.writeJSON(svc.teamsFile, teams);

            notifyErpStaff({
                type: 'CONTRACTOR_SIGNUP',
                title: `🛠️ Đăng ký Đội Thầu mới: ${name}`,
                body: `Đội trưởng: ${leader} • SĐT: ${phone} • Khu vực: ${newTeam.coverage_areas} (${memberCount} thợ) — chờ duyệt trong Danh Bạ Đội Thầu.`,
                link: '#contractor-teams',
                sender_id: null,
                sender_name: 'SUNGO Shop - Cổng Nhà Thầu',
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'],
                data: { team_id: newId }
            });

            return res.status(201).json({
                success: true,
                pending: true,
                message: '🎉 SUNGO đã nhận hồ sơ đăng ký Đội Thầu của anh/chị! Sau khi Giám đốc xác minh và duyệt trong Danh Bạ Đội Thầu, tài khoản sẽ tự động mở khóa Sàn Dự Án.',
                team: svc.safeTeamPublicDto(newTeam)
            });
        } catch (err) {
            console.error('[Contractor Register Error]:', err);
            return res.status(500).json({ success: false, message: 'Lỗi gửi hồ sơ đăng ký, vui lòng thử lại.' });
        }
    });

    /** POST /api/portal/contractor/login — Đăng nhập riêng bằng SĐT + Mật khẩu Nhà Thầu */
    contractorRouter.post('/login', async (req, res) => {
        try {
            if (!rateLimit('c-login:' + clientIp(req), 25, 15 * 60 * 1000)) {
                return res.status(429).json({ success: false, message: 'Thử đăng nhập quá nhiều lần, vui lòng đợi 15 phút.' });
            }
            const phone = str(req.body && (req.body.phone || req.body.identifier), 40);
            const password = String((req.body && req.body.password) || '');
            if (!phone || !password) {
                return res.status(400).json({ success: false, message: 'Vui lòng nhập Số điện thoại và Mật khẩu.' });
            }

            const team = svc.findTeamByPhone(phone);
            if (!team || !team.portal_password_hash) {
                return res.status(401).json({ success: false, message: 'Số điện thoại hoặc mật khẩu Nhà Thầu chưa đúng (hoặc chưa được cấp mật khẩu App).' });
            }
            const ok = await bcrypt.compare(password, team.portal_password_hash);
            if (!ok) {
                return res.status(401).json({ success: false, message: 'Số điện thoại hoặc mật khẩu Nhà Thầu chưa đúng.' });
            }

            const st = String(team.status || 'ACTIVE').toUpperCase();
            if (st === 'PENDING_APPROVAL') {
                return res.status(403).json({
                    success: false,
                    pending: true,
                    message: 'Hồ sơ Đội Thầu của bạn đang chờ SUNGO duyệt. Vui lòng đợi thông báo hoặc liên hệ Hotline SUNGO.'
                });
            }
            if (st !== 'ACTIVE' || team.portal_enabled === false) {
                return res.status(403).json({
                    success: false,
                    message: 'Tài khoản Nhà Thầu hiện đang bị tạm ngưng hoặc khóa truy cập.'
                });
            }

            const token = signContractorToken(team);
            return res.json({
                success: true,
                message: `Chào mừng ${team.name}! Đã đăng nhập Cổng Nhà Thầu SUNGO.`,
                token,
                team: svc.safeTeamPublicDto(team)
            });
        } catch (err) {
            console.error('[Contractor Login Error]:', err);
            return res.status(500).json({ success: false, message: 'Lỗi đăng nhập Cổng Nhà Thầu.' });
        }
    });

    /** POST /api/portal/contractor/activate — Đặt mật khẩu từ Link Zalo do ERP cấp */
    contractorRouter.post('/activate', async (req, res) => {
        try {
            if (!rateLimit('c-act:' + clientIp(req), 20, 15 * 60 * 1000)) {
                return res.status(429).json({ success: false, message: 'Thao tác quá nhiều lần, vui lòng thử lại sau.' });
            }
            const rawToken = str(req.body && req.body.token, 160);
            const password = String((req.body && req.body.password) || '');
            if (!rawToken) return res.status(400).json({ success: false, message: 'Link kích hoạt không hợp lệ.' });
            if (password.length < 6 || password.length > 120) {
                return res.status(400).json({ success: false, message: 'Mật khẩu phải có từ 6 ký tự trở lên.' });
            }

            const tokenHash = svc.sha256(rawToken);
            const teams = svc.readJSON(svc.teamsFile);
            const idx = teams.findIndex(t => t.portal_setup_token_hash === tokenHash);
            if (idx === -1) {
                return res.status(400).json({ success: false, message: 'Link kích hoạt đã được sử dụng hoặc không tồn tại. Vui lòng nhờ SUNGO gửi lại link mới.' });
            }
            const team = teams[idx];
            if (team.portal_setup_expires_at && new Date(team.portal_setup_expires_at).getTime() < Date.now()) {
                return res.status(400).json({ success: false, message: 'Link kích hoạt đã hết hạn (quá 72 giờ). Vui lòng nhờ SUNGO gửi lại link mới.' });
            }
            const st = String(team.status || 'ACTIVE').toUpperCase();
            if (st !== 'ACTIVE') {
                return res.status(403).json({ success: false, message: 'Hồ sơ Đội Thầu hiện đang tạm ngưng, không thể kích hoạt.' });
            }

            teams[idx].portal_password_hash = await bcrypt.hash(password, 10);
            teams[idx].portal_setup_token_hash = null;
            teams[idx].portal_setup_expires_at = null;
            teams[idx].portal_enabled = true;
            teams[idx].portal_activated_at = new Date().toISOString();
            teams[idx].portal_token_version = (Number(teams[idx].portal_token_version) || 1) + 1;
            teams[idx].updated_at = new Date().toISOString();
            svc.writeJSON(svc.teamsFile, teams);

            const token = signContractorToken(teams[idx]);
            return res.json({
                success: true,
                message: '🎉 Kích hoạt & đặt mật khẩu Cổng Nhà Thầu thành công!',
                token,
                team: svc.safeTeamPublicDto(teams[idx])
            });
        } catch (err) {
            console.error('[Contractor Activate Error]:', err);
            return res.status(500).json({ success: false, message: 'Lỗi kích hoạt tài khoản Nhà Thầu.' });
        }
    });

    /** GET /api/portal/contractor/me — Kiểm tra trạng thái Nhà Thầu của phiên hiện tại (Customer hoặc Contractor) */
    contractorRouter.get('/me', async (req, res) => {
        try {
            const sess = await resolveContractorSession(req);
            if (!sess.team) {
                return res.json({ success: true, is_contractor: false, status: 'NONE', team: null });
            }
            const active = svc.isTeamPortalActive(sess.team);
            const projects = svc.readJSON(svc.dbFile);
            const myAssigned = active ? projects.filter(p => Number(p.assigned_contractor_id) === Number(sess.team.id) || Number(p.assigned_supervisor_id) === Number(sess.team.id)) : [];
            const openCount = active ? projects.filter(p => p.is_public_bidding === true && String(p.status || '').toUpperCase() !== 'COMPLETED').length : 0;

            return res.json({
                success: true,
                is_contractor: active,
                status: active ? 'ACTIVE' : String(sess.team.status || 'PAUSED').toUpperCase(),
                auth_mode: sess.authMode,
                team: svc.safeTeamPublicDto(sess.team),
                counts: {
                    marketplace_open: openCount,
                    my_projects: myAssigned.length,
                    in_progress: myAssigned.filter(p => !['COMPLETED'].includes(String(p.status || '').toUpperCase())).length
                }
            });
        } catch (err) {
            return res.status(500).json({ success: false, message: 'Không tải được trạng thái Nhà Thầu.' });
        }
    });

    // =========================================================================
    // 2. SÀN DỰ ÁN TOÀN QUỐC (CHỈ HIỆN DỰ ÁN ĐÃ BẬT MỜI THẦU, ẨN 100% PII & GIÁ VỐN)
    // =========================================================================

    /** GET /api/portal/contractor/marketplace */
    contractorRouter.get('/marketplace', requireActiveContractor, async (req, res) => {
        try {
            const projects = svc.readJSON(svc.dbFile);
            const bids = svc.readJSON(svc.bidsFile);
            const companyMap = await loadCompanyNameMap();
            const teamId = Number(req.contractor.id);

            const openProjects = projects.filter(p => {
                if (String(p.status || '').toUpperCase() === 'COMPLETED') return false;
                if (p.is_public_bidding === true) return true;
                return false;
            });
            openProjects.sort((a, b) => Number(b.id) - Number(a.id));

            const data = openProjects.map(p => {
                const pBids = bids.filter(b => Number(b.project_id) === Number(p.id));
                const myBid = pBids.find(b => Number(b.team_id) === teamId) || null;
                return svc.sanitizeProjectForMarketplace(p, myBid, pBids.length, companyMap);
            });

            return res.json({ success: true, data });
        } catch (err) {
            return res.status(500).json({ success: false, message: 'Không tải được Sàn Dự Án.' });
        }
    });

    /** POST /api/portal/contractor/projects/:id/bid — Nhà thầu nộp/sửa báo giá nhận kèo */
    contractorRouter.post('/projects/:id/bid', requireActiveContractor, async (req, res) => {
        try {
            const projectId = Number(req.params.id);
            const projects = svc.readJSON(svc.dbFile);
            const project = projects.find(x => Number(x.id) === projectId);
            if (!project || project.is_public_bidding !== true || String(project.status || '').toUpperCase() === 'COMPLETED') {
                return res.status(400).json({ success: false, message: 'Dự án này hiện không mở mời thầu trên Sàn.' });
            }

            const b = req.body || {};
            const laborPrice = Math.round(parseFloat(b.labor_price || b.total_bid_amount) || 0);
            if (laborPrice <= 0) {
                return res.status(400).json({ success: false, message: 'Vui lòng nhập giá chào nhân công hợp lệ (> 0 đ).' });
            }
            const teamSize = Math.min(100, Math.max(1, parseInt(b.team_size, 10) || Number(req.contractor.member_count) || 4));
            const estimatedDays = Math.min(180, Math.max(1, parseInt(b.estimated_days, 10) || 2));
            const warrantyMonths = Math.min(120, Math.max(1, parseInt(b.warranty_months, 10) || 24));
            const notes = str(b.notes, 400);

            const bids = svc.readJSON(svc.bidsFile);
            const existingIdx = bids.findIndex(x => Number(x.project_id) === projectId && Number(x.team_id) === Number(req.contractor.id));

            let savedBid;
            if (existingIdx !== -1) {
                if (bids[existingIdx].status === 'ACCEPTED') {
                    return res.status(400).json({ success: false, message: 'Báo giá này đã được duyệt trúng thầu, không thể sửa.' });
                }
                bids[existingIdx] = {
                    ...bids[existingIdx],
                    team_name: req.contractor.name,
                    team_phone: req.contractor.phone,
                    team_rating: Number(req.contractor.rating_avg) || 5,
                    labor_price: laborPrice,
                    extra_cost: 0,
                    total_bid_amount: laborPrice,
                    team_size: teamSize,
                    estimated_days: estimatedDays,
                    warranty_months: warrantyMonths,
                    notes,
                    source: 'SHOP_PORTAL',
                    updated_at: new Date().toISOString()
                };
                savedBid = bids[existingIdx];
            } else {
                const newBidId = bids.length > 0 ? Math.max(...bids.map(x => Number(x.id) || 0)) + 1 : 1;
                savedBid = {
                    id: newBidId,
                    project_id: projectId,
                    project_code: project.project_code,
                    project_name: project.project_name,
                    company_code: project.company_code || 'HQ',
                    team_id: Number(req.contractor.id),
                    team_name: req.contractor.name,
                    team_phone: req.contractor.phone || '',
                    team_rating: Number(req.contractor.rating_avg) || 5.0,
                    bidder_type: req.contractor.type || 'CONSTRUCTION',
                    labor_price: laborPrice,
                    extra_cost: 0,
                    total_bid_amount: laborPrice,
                    team_size: teamSize,
                    estimated_days: estimatedDays,
                    warranty_months: warrantyMonths,
                    notes,
                    source: 'SHOP_PORTAL',
                    status: 'PENDING',
                    created_at: new Date().toISOString()
                };
                bids.push(savedBid);
            }
            svc.writeJSON(svc.bidsFile, bids);

            notifyErpStaff({
                type: 'CONTRACTOR_BID',
                title: `🔨 Báo giá nhận thầu mới: ${project.project_code}`,
                body: `${req.contractor.name} chào giá ${laborPrice.toLocaleString('vi-VN')} đ (${teamSize} thợ • ${estimatedDays} ngày) cho "${project.project_name}".`,
                link: '#project-contractors',
                sender_id: null,
                sender_name: req.contractor.name,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'],
                data: { project_id: projectId, bid_id: savedBid.id, company_code: project.company_code || 'HQ' }
            });

            return res.status(201).json({
                success: true,
                message: '🎉 Đã gửi báo giá nhận thầu thành công! Quản lý dự án sẽ xem và thông báo duyệt giao việc.',
                data: savedBid
            });
        } catch (err) {
            return res.status(500).json({ success: false, message: 'Không thể gửi báo giá lúc này.' });
        }
    });

    // =========================================================================
    // 3. CÔNG TRÌNH ĐƯỢC GIAO (CHỈ XEM DỰ ÁN CỦA ĐÚNG TEAM_ID, ĐỒNG BỘ THẲNG VÀO ERP)
    // =========================================================================

    function assertAssignedProject(projectId, teamId) {
        const projects = svc.readJSON(svc.dbFile);
        const p = projects.find(x => Number(x.id) === Number(projectId));
        if (!p) return { ok: false, status: 404, error: 'Không tìm thấy dự án.' };
        const assigned = Number(p.assigned_contractor_id) === Number(teamId) ||
            Number(p.assigned_supervisor_id) === Number(teamId) ||
            Number(p.assigned_supplier_id) === Number(teamId);
        if (!assigned) {
            return { ok: false, status: 403, error: '⛔ Bạn chỉ được thao tác trên dự án đã giao cho đội của mình.' };
        }
        return { ok: true, project: p };
    }

    /** GET /api/portal/contractor/my-projects */
    contractorRouter.get('/my-projects', requireActiveContractor, async (req, res) => {
        try {
            const teamId = Number(req.contractor.id);
            const projects = svc.readJSON(svc.dbFile);
            const handovers = svc.readJSON(svc.handoverFile);
            const companyMap = await loadCompanyNameMap();

            const mine = projects
                .filter(p =>
                    Number(p.assigned_contractor_id) === teamId ||
                    Number(p.assigned_supervisor_id) === teamId ||
                    Number(p.assigned_supplier_id) === teamId
                )
                .sort((a, b) => Number(b.id) - Number(a.id));

            const data = mine.map(p => {
                const ho = handovers.find(h => Number(h.project_id) === Number(p.id)) || null;
                return svc.sanitizeProjectForAwardedContractor(p, teamId, ho, companyMap);
            });

            const totals = data.reduce((acc, p) => {
                acc.total_agreed += p.agreed_labor_price || 0;
                acc.total_paid += p.contractor_paid || 0;
                acc.total_remaining += p.contractor_remaining || 0;
                return acc;
            }, { total_agreed: 0, total_paid: 0, total_remaining: 0 });

            return res.json({ success: true, data, totals });
        } catch (err) {
            return res.status(500).json({ success: false, message: 'Không tải được danh sách công trình.' });
        }
    });

    /** POST /api/portal/contractor/projects/:id/checkin */
    contractorRouter.post('/projects/:id/checkin', requireActiveContractor, (req, res) => {
        const check = assertAssignedProject(req.params.id, req.contractor.id);
        if (!check.ok) return res.status(check.status).json({ success: false, message: check.error });
        const updated = svc.applyProjectCheckin(req.params.id, req.contractor.name, req.body || {}, 'CONTRACTOR');
        return res.json({
            success: true,
            message: '✅ Đã Check-in GPS hiện trường & đồng bộ về SUNGO ERP!',
            data: svc.sanitizeProjectForAwardedContractor(updated, req.contractor.id)
        });
    });

    /** POST /api/portal/contractor/projects/:id/checklist */
    contractorRouter.post('/projects/:id/checklist', requireActiveContractor, (req, res) => {
        const check = assertAssignedProject(req.params.id, req.contractor.id);
        if (!check.ok) return res.status(check.status).json({ success: false, message: check.error });
        const { index, done } = req.body || {};
        const updated = svc.applyProjectChecklistToggle(req.params.id, req.contractor.name, index, done, 'CONTRACTOR');
        if (!updated) return res.status(400).json({ success: false, message: 'Hạng mục công việc không hợp lệ.' });
        return res.json({
            success: true,
            message: '✅ Đã cập nhật tiến độ hạng mục!',
            data: svc.sanitizeProjectForAwardedContractor(updated, req.contractor.id)
        });
    });

    /** POST /api/portal/contractor/projects/:id/log */
    contractorRouter.post('/projects/:id/log', requireActiveContractor, (req, res) => {
        const check = assertAssignedProject(req.params.id, req.contractor.id);
        if (!check.ok) return res.status(check.status).json({ success: false, message: check.error });
        const out = svc.applyProjectLogNote(req.params.id, req.contractor.name, req.body && req.body.text, req.body && req.body.stage, 'CONTRACTOR');
        if (!out) return res.status(400).json({ success: false, message: 'Vui lòng nhập nội dung nhật ký.' });
        return res.json({
            success: true,
            message: '✅ Đã ghi nhật ký công trình!',
            data: svc.sanitizeProjectForAwardedContractor(out.project, req.contractor.id)
        });
    });

    /** POST /api/portal/contractor/projects/:id/upload-photo — Tải ảnh & gắn thẳng vào Hồ sơ dự án */
    contractorRouter.post('/projects/:id/upload-photo', requireActiveContractor, async (req, res) => {
        try {
            const check = assertAssignedProject(req.params.id, req.contractor.id);
            if (!check.ok) return res.status(check.status).json({ success: false, message: check.error });

            const file = await parseUploadImage(req, res);
            const up = await googleDriveService.uploadFile({
                buffer: file.buffer,
                originalname: file.originalname,
                mimetype: file.mimetype,
                subfolder: 'project-contractors'
            });
            const out = svc.applyProjectPhoto(req.params.id, req.contractor.name, {
                url: up.url,
                stage: req.body && req.body.stage,
                caption: req.body && req.body.caption,
                name: req.body && req.body.name
            }, 'CONTRACTOR');

            return res.json({
                success: true,
                message: '📸 Đã tải ảnh lên & đồng bộ vào Hồ sơ Dự Án!',
                photo: out.photo,
                data: svc.sanitizeProjectForAwardedContractor(out.project, req.contractor.id)
            });
        } catch (err) {
            return res.status(err.status || 500).json({ success: false, message: err.message || 'Lỗi tải ảnh lên.' });
        }
    });

    /** POST /api/portal/contractor/projects/:id/handover — Nộp thông tin App Inverter & yêu cầu nghiệm thu */
    contractorRouter.post('/projects/:id/handover', requireActiveContractor, (req, res) => {
        const check = assertAssignedProject(req.params.id, req.contractor.id);
        if (!check.ok) return res.status(check.status).json({ success: false, message: check.error });
        const out = svc.applyProjectHandover(req.params.id, req.contractor.name, req.body || {}, 'CONTRACTOR');
        if (!out) return res.status(404).json({ success: false, message: 'Không tìm thấy dự án.' });

        if (req.body && req.body.request_inspection) {
            notifyErpStaff({
                type: 'CONTRACTOR_HANDOVER',
                title: `✅ Yêu cầu nghiệm thu: ${out.project.project_code}`,
                body: `${req.contractor.name} đã nộp thông tin bàn giao & App Inverter cho "${out.project.project_name}".`,
                link: '#project-contractors',
                sender_id: null,
                sender_name: req.contractor.name,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'],
                data: { project_id: out.project.id, company_code: out.project.company_code || 'HQ' }
            });
        }

        return res.json({
            success: true,
            message: '🎉 Đã lưu thông tin bàn giao & App Inverter về SUNGO ERP!',
            data: svc.sanitizeProjectForAwardedContractor(out.project, req.contractor.id, out.handover)
        });
    });

    // =========================================================================
    // 4. LINK THI CÔNG NHANH CHO THỢ THỜI VỤ (/api/portal/field/:token/*)
    // =========================================================================

    function verifyFieldPinMiddleware(req, res, next) {
        const rawToken = String(req.params.token || '').trim();
        const found = svc.findProjectByMagicToken(rawToken);
        if (!found) {
            return res.status(404).json({ success: false, message: 'Link thi công không tồn tại hoặc đã bị thay đổi.' });
        }
        const usable = svc.checkMagicLinkUsable(found.project);
        if (!usable.ok) {
            return res.status(usable.status).json({ success: false, code: usable.code, message: usable.error });
        }
        const providedPin = String(
            req.headers['x-field-pin'] ||
            (req.body && req.body.pin) ||
            (req.query && req.query.pin) ||
            ''
        ).trim();
        const expectedPin = String(found.project.magic_link.pin || '').trim();
        if (expectedPin && providedPin !== expectedPin) {
            if (!rateLimit('field-pin:' + clientIp(req) + ':' + found.project.id, 15, 15 * 60 * 1000)) {
                return res.status(429).json({ success: false, message: 'Nhập sai mã PIN quá nhiều lần, vui lòng đợi 15 phút.' });
            }
            return res.status(401).json({ success: false, code: 'INVALID_PIN', message: 'Mã PIN không đúng. Vui lòng kiểm tra lại tin nhắn Zalo từ SUNGO.' });
        }
        req.fieldProject = found.project;
        req.fieldActor = found.project.magic_link.worker_label || 'Đội thợ thi công (Link Zalo)';
        next();
    }

    /** GET /api/portal/field/:token/meta — Thông tin tối thiểu trước khi nhập PIN (KHÔNG lộ PII khách!) */
    fieldRouter.get('/:token/meta', (req, res) => {
        const found = svc.findProjectByMagicToken(req.params.token);
        if (!found) {
            return res.status(404).json({ success: false, message: 'Link thi công không tồn tại hoặc không hợp lệ.' });
        }
        const usable = svc.checkMagicLinkUsable(found.project);
        return res.json({
            success: true,
            usable: usable.ok,
            locked_reason: usable.ok ? null : usable.error,
            project_code: found.project.project_code,
            system_summary: `${found.project.system_type || 'Hybrid'} • ${found.project.capacity_kwp || 0} kWp`,
            area_summary: [found.project.district, found.project.province_city].filter(Boolean).join(', '),
            worker_label: found.project.magic_link.worker_label || 'Đội thợ thi công',
            pin_required: Boolean(found.project.magic_link.pin)
        });
    });

    /** POST /api/portal/field/:token/verify — Xác nhận PIN & mở hồ sơ công trình */
    fieldRouter.post('/:token/verify', verifyFieldPinMiddleware, (req, res) => {
        const handovers = svc.readJSON(svc.handoverFile);
        const ho = handovers.find(h => Number(h.project_id) === Number(req.fieldProject.id)) || null;
        return res.json({
            success: true,
            data: svc.sanitizeProjectForMagicLink(req.fieldProject, ho)
        });
    });

    /** POST /api/portal/field/:token/checkin */
    fieldRouter.post('/:token/checkin', verifyFieldPinMiddleware, (req, res) => {
        const updated = svc.applyProjectCheckin(req.fieldProject.id, req.fieldActor, req.body || {}, 'MAGIC_LINK');
        return res.json({
            success: true,
            message: '✅ Đã Check-in GPS hiện trường thành công!',
            data: svc.sanitizeProjectForMagicLink(updated)
        });
    });

    /** POST /api/portal/field/:token/checklist */
    fieldRouter.post('/:token/checklist', verifyFieldPinMiddleware, (req, res) => {
        const { index, done } = req.body || {};
        const updated = svc.applyProjectChecklistToggle(req.fieldProject.id, req.fieldActor, index, done, 'MAGIC_LINK');
        if (!updated) return res.status(400).json({ success: false, message: 'Hạng mục công việc không hợp lệ.' });
        return res.json({
            success: true,
            message: '✅ Đã cập nhật hạng mục công việc!',
            data: svc.sanitizeProjectForMagicLink(updated)
        });
    });

    /** POST /api/portal/field/:token/log */
    fieldRouter.post('/:token/log', verifyFieldPinMiddleware, (req, res) => {
        const out = svc.applyProjectLogNote(req.fieldProject.id, req.fieldActor, req.body && req.body.text, req.body && req.body.stage, 'MAGIC_LINK');
        if (!out) return res.status(400).json({ success: false, message: 'Vui lòng nhập nội dung ghi chú.' });
        return res.json({
            success: true,
            message: '✅ Đã ghi nhật ký thi công!',
            data: svc.sanitizeProjectForMagicLink(out.project)
        });
    });

    /** POST /api/portal/field/:token/upload-photo */
    fieldRouter.post('/:token/upload-photo', verifyFieldPinMiddleware, async (req, res) => {
        try {
            const file = await parseUploadImage(req, res);
            const up = await googleDriveService.uploadFile({
                buffer: file.buffer,
                originalname: file.originalname,
                mimetype: file.mimetype,
                subfolder: 'project-contractors'
            });
            const out = svc.applyProjectPhoto(req.fieldProject.id, req.fieldActor, {
                url: up.url,
                stage: req.body && req.body.stage,
                caption: req.body && req.body.caption,
                name: req.body && req.body.name
            }, 'MAGIC_LINK');
            return res.json({
                success: true,
                message: '📸 Đã gửi ảnh công trình về SUNGO thành công!',
                photo: out.photo,
                data: svc.sanitizeProjectForMagicLink(out.project)
            });
        } catch (err) {
            return res.status(err.status || 500).json({ success: false, message: err.message || 'Lỗi tải ảnh lên.' });
        }
    });

    /** POST /api/portal/field/:token/handover */
    fieldRouter.post('/:token/handover', verifyFieldPinMiddleware, (req, res) => {
        const out = svc.applyProjectHandover(req.fieldProject.id, req.fieldActor, req.body || {}, 'MAGIC_LINK');
        if (!out) return res.status(404).json({ success: false, message: 'Không tìm thấy dự án.' });
        if (req.body && req.body.request_inspection) {
            notifyErpStaff({
                type: 'CONTRACTOR_HANDOVER',
                title: `✅ Thợ gửi nghiệm thu (Link Zalo): ${out.project.project_code}`,
                body: `${req.fieldActor} đã cập nhật ảnh & App Inverter cho "${out.project.project_name}".`,
                link: '#project-contractors',
                sender_id: null,
                sender_name: req.fieldActor,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'],
                data: { project_id: out.project.id, company_code: out.project.company_code || 'HQ' }
            });
        }
        return res.json({
            success: true,
            message: '🎉 Đã lưu thông tin bàn giao & App Inverter thành công!',
            data: svc.sanitizeProjectForMagicLink(out.project, out.handover)
        });
    });

    return { contractorRouter, fieldRouter };
}

module.exports = { createContractorPortalRouters };
