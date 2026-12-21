const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dataDir = path.join(__dirname, '../data');
const dbFile = path.join(dataDir, 'bidding_projects.json');
const teamsFile = path.join(dataDir, 'contractor_teams.json');
const bidsFile = path.join(dataDir, 'project_bids.json');
const handoverFile = path.join(dataDir, 'bidding_handovers.json');

const PORTAL_PUBLIC_URL = (process.env.PORTAL_PUBLIC_URL || 'https://shop.sungo.vn').replace(/\/+$/, '');

const DEFAULT_CHECKLIST = [
    { id: 'c1', title: 'Khảo sát hiện trường & chốt phương án lắp đặt', done: false },
    { id: 'c2', title: 'Xuất kho & giao vật tư đến công trình', done: false },
    { id: 'c3', title: 'Lắp đặt khung giàn & tấm pin năng lượng mặt trời', done: false },
    { id: 'c4', title: 'Lắp đặt Inverter, Pin lưu trữ & Tủ điện AC/DC', done: false },
    { id: 'c5', title: 'Kéo dây DC/AC, bấm MC4 & đóng cọc tiếp địa', done: false },
    { id: 'c6', title: 'Đấu nối đóng điện, kiểm tra thông số vận hành', done: false },
    { id: 'c7', title: 'Cài đặt App giám sát Inverter & hướng dẫn khách', done: false },
    { id: 'c8', title: 'Chụp ảnh hoàn công & ký biên bản nghiệm thu', done: false }
];

function ensureFiles() {
    try {
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
        if (!fs.existsSync(teamsFile)) fs.writeFileSync(teamsFile, '[]', 'utf8');
        if (!fs.existsSync(dbFile)) fs.writeFileSync(dbFile, '[]', 'utf8');
        if (!fs.existsSync(bidsFile)) fs.writeFileSync(bidsFile, '[]', 'utf8');
        if (!fs.existsSync(handoverFile)) fs.writeFileSync(handoverFile, '[]', 'utf8');
    } catch (e) {
        console.error('[ContractorPortal] Init file error:', e.message);
    }
}
ensureFiles();

function readJSON(file) {
    try {
        if (!fs.existsSync(file)) return [];
        const raw = fs.readFileSync(file, 'utf8');
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function writeJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function sha256(s) {
    return crypto.createHash('sha256').update(String(s || '')).digest('hex');
}

function normalizePhoneDigits(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('84') && digits.length >= 11) return '0' + digits.slice(2);
    return digits;
}

function phoneVariants(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return [];
    const set = new Set([digits]);
    if (digits.startsWith('84') && digits.length >= 11) set.add('0' + digits.slice(2));
    if (digits.startsWith('0') && digits.length >= 10) set.add('84' + digits.slice(1));
    return [...set];
}

function phonesMatch(a, b) {
    const na = normalizePhoneDigits(a);
    const nb = normalizePhoneDigits(b);
    return Boolean(na && nb && na.length >= 9 && na === nb);
}

function getChecklistForProject(p) {
    if (Array.isArray(p.checklist) && p.checklist.length > 0) return p.checklist;
    return DEFAULT_CHECKLIST.map(c => ({ ...c }));
}

function companyLabel(code, companyNameMap = {}) {
    const c = String(code || 'HQ').toUpperCase().trim() || 'HQ';
    if (companyNameMap[c]) return companyNameMap[c];
    return c === 'HQ' ? 'SUNGO Hội Sở' : `Chi nhánh ${c}`;
}

/**
 * Strip sensitive auth hashes before returning team records to ERP admin UI
 */
function safeTeamErpDto(t) {
    if (!t) return null;
    const copy = { ...t };
    const hasPassword = Boolean(copy.portal_password_hash);
    const setupExp = copy.portal_setup_expires_at || null;
    const hasPendingSetup = Boolean(copy.portal_setup_token_hash && setupExp && new Date(setupExp).getTime() > Date.now());
    delete copy.portal_password_hash;
    delete copy.portal_setup_token_hash;
    return {
        ...copy,
        status: copy.status || 'ACTIVE',
        portal_enabled: copy.portal_enabled !== false,
        portal_has_password: hasPassword,
        portal_has_pending_link: hasPendingSetup,
        portal_setup_expires_at: hasPendingSetup ? setupExp : null,
        portal_activated_at: copy.portal_activated_at || null,
        portal_token_version: Number(copy.portal_token_version) || 1,
        registration_source: copy.registration_source || 'ERP'
    };
}

/**
 * Safe team DTO returned to the contractor themselves on SUNGO Shop (NO internal_note, NO hashes)
 */
function safeTeamPublicDto(t) {
    if (!t) return null;
    return {
        id: Number(t.id),
        code: t.code || `TEAM-${String(t.id).padStart(2, '0')}`,
        name: t.name || '',
        type: t.type || 'CONSTRUCTION',
        leader: t.leader || '',
        phone: t.phone || '',
        email: t.email || '',
        coverage_areas: t.coverage_areas || '',
        member_count: Number(t.member_count) || 4,
        unit_price_per_kwp: Number(t.unit_price_per_kwp) || 0,
        rating_avg: Number(t.rating_avg) || 5.0,
        total_projects_done: Number(t.total_projects_done) || 0,
        skills: t.skills || '',
        bank_info: t.bank_info || '',
        status: t.status || 'ACTIVE',
        portal_enabled: t.portal_enabled !== false,
        portal_activated_at: t.portal_activated_at || null
    };
}

/**
 * Safe Magic Link status for ERP UI (never exposes token_hash)
 */
function safeMagicLinkErpInfo(p) {
    if (!p || !p.magic_link || !p.magic_link.token_hash) return null;
    const ml = p.magic_link;
    const isCompleted = String(p.status || '').toUpperCase() === 'COMPLETED';
    const isExpired = ml.expires_at ? (new Date(ml.expires_at).getTime() < Date.now()) : false;
    const active = !ml.revoked && !isExpired && !isCompleted;
    return {
        active,
        revoked: Boolean(ml.revoked),
        expired: isExpired,
        auto_locked_completed: isCompleted,
        pin: ml.pin || '',
        worker_label: ml.worker_label || 'Đội thợ thi công',
        url: ml.url || '',
        created_by: ml.created_by || '',
        created_at: ml.created_at || null,
        expires_at: ml.expires_at || null,
        last_used_at: ml.last_used_at || null,
        submission_count: Number(ml.submission_count) || 0
    };
}

function sanitizeBomWithoutPrices(bomItems) {
    if (!Array.isArray(bomItems)) return [];
    return bomItems
        .filter(b => b && String(b.name || '').trim())
        .map(b => ({
            name: String(b.name || '').trim(),
            qty: Number(b.qty) || 1,
            unit: String(b.unit || 'Bộ').trim(),
            note: String(b.note || '').trim()
        }));
}

function sanitizePhotos(photos, onlySurvey = false) {
    if (!Array.isArray(photos)) return [];
    return photos
        .map(ph => {
            if (typeof ph === 'string') return { url: ph, name: 'Ảnh hiện trường', caption: '', stage: 'KHAO_SAT', source: 'COMPANY', uploaded_at: '' };
            return {
                url: ph.url || '',
                name: ph.name || ph.caption || 'Ảnh hiện trường',
                caption: ph.caption || ph.name || '',
                stage: ph.stage || 'THI_CONG',
                source: ph.source || 'COMPANY',
                uploaded_at: ph.uploaded_at || ''
            };
        })
        .filter(ph => ph.url && (!onlySurvey || ph.stage === 'KHAO_SAT'));
}

/**
 * STRICT ALLOWLIST — Marketplace listing BEFORE award.
 * ZERO customer PII, ZERO street address, ZERO contract value, ZERO cost price!
 */
function sanitizeProjectForMarketplace(p, myBid = null, bidsCount = 0, companyNameMap = {}) {
    if (!p) return null;
    const safeArea = [p.district, p.province_city].filter(Boolean).join(', ') || (p.province_city || 'Toàn quốc');
    return {
        id: Number(p.id),
        project_code: p.project_code || `DA-${p.id}`,
        project_name: p.project_name || 'Dự Án Điện Mặt Trời',
        company_code: String(p.company_code || 'HQ').toUpperCase(),
        company_label: companyLabel(p.company_code, companyNameMap),
        customer_type: p.customer_type || 'Nhà dân',
        province_city: p.province_city || '',
        district: p.district || '',
        area_summary: safeArea,
        system_type: p.system_type || 'Hybrid',
        capacity_kwp: Number(p.capacity_kwp) || 0,
        battery_kwh: Number(p.battery_kwh) || 0,
        inverter_model: p.inverter_model || '',
        roof_type: p.roof_type || '',
        roof_direction: p.roof_direction || '',
        expected_start_date: p.expected_start_date || '',
        expected_end_date: p.expected_end_date || '',
        bidding_budget: Math.round(Number(p.bidding_budget || p.labor_cost || 0)),
        bidding_deadline: p.bidding_deadline || '',
        bidding_note: p.bidding_note || '',
        site_notes: p.site_notes || '',
        construction_requirements: p.construction_requirements || '',
        bom_items: sanitizeBomWithoutPrices(p.bom_items),
        survey_photos: sanitizePhotos(p.survey_photos, true),
        bids_count: Number(bidsCount) || 0,
        my_bid: myBid ? {
            id: myBid.id,
            total_bid_amount: Number(myBid.total_bid_amount || myBid.labor_price || 0),
            team_size: Number(myBid.team_size) || 4,
            estimated_days: Number(myBid.estimated_days) || 2,
            warranty_months: Number(myBid.warranty_months) || 24,
            notes: myBid.notes || '',
            status: myBid.status || 'PENDING',
            created_at: myBid.created_at || null
        } : null,
        is_unlocked: false,
        created_at: p.created_at || null
    };
}

/**
 * STRICT ALLOWLIST — Awarded Contractor workspace AFTER award.
 * Unlocks customer site contact + BOM (without prices) + ONLY contractor's own labor fee & payouts.
 * STRICTLY STRIPS contract_value, equipment_revenue, estimated_cost, profit, BOQ, order_code, customer INCOME!
 */
function sanitizeProjectForAwardedContractor(p, teamId, handover = null, companyNameMap = {}) {
    if (!p) return null;
    const agreedPrice = Math.round(Number(p.contractor_agreed_price || p.labor_cost || 0));
    const entries = Array.isArray(p.finance_entries) ? p.finance_entries : [];
    const contractorPayments = entries
        .filter(e => e && e.entry_type === 'EXPENSE' && e.sub_type === 'CONTRACTOR_PAY')
        .map(e => ({
            id: e.id,
            date: e.date || '',
            amount: Math.round(Number(e.amount) || 0),
            payment_method: e.payment_method || '',
            notes: e.notes || ''
        }));
    const paidAmount = contractorPayments.reduce((s, x) => s + x.amount, 0);
    const appMon = p.app_monitor || (handover ? {
        app_name: handover.app_name || '',
        app_account: handover.app_account || '',
        app_password: handover.app_password || '',
        app_status: handover.app_status || ''
    } : { app_name: '', app_account: '', app_password: '' });

    return {
        id: Number(p.id),
        project_code: p.project_code || `DA-${p.id}`,
        project_name: p.project_name || 'Dự Án Điện Mặt Trời',
        company_code: String(p.company_code || 'HQ').toUpperCase(),
        company_label: companyLabel(p.company_code, companyNameMap),
        status: p.status || 'ASSIGNED',
        progress: Number(p.progress) || 0,
        is_unlocked: true,
        // Unlocked site contact for awarded team ONLY
        customer_name: p.customer_name || '',
        customer_phone: p.customer_phone || '',
        customer_contact_person: p.customer_contact_person || '',
        customer_type: p.customer_type || 'Nhà dân',
        province_city: p.province_city || '',
        district: p.district || '',
        address: p.address || [p.district, p.province_city].filter(Boolean).join(', '),
        gps_location: p.gps_location || '',
        // Technical specs & BOM (no prices)
        system_type: p.system_type || 'Hybrid',
        capacity_kwp: Number(p.capacity_kwp) || 0,
        battery_kwh: Number(p.battery_kwh) || 0,
        inverter_model: p.inverter_model || '',
        roof_type: p.roof_type || '',
        roof_direction: p.roof_direction || '',
        expected_start_date: p.expected_start_date || '',
        expected_end_date: p.expected_end_date || '',
        site_notes: p.site_notes || '',
        construction_requirements: p.construction_requirements || '',
        contractor_terms: p.contractor_terms || '',
        bom_items: sanitizeBomWithoutPrices(p.bom_items),
        // Execution state
        checklist: getChecklistForProject(p),
        checkin_data: p.checkin_data || null,
        survey_photos: sanitizePhotos(p.survey_photos, false),
        app_monitor: {
            app_name: appMon.app_name || '',
            app_account: appMon.app_account || '',
            app_password: appMon.app_password || ''
        },
        project_logs: (Array.isArray(p.project_logs) ? p.project_logs : []).slice(0, 30).map(lg => ({
            id: lg.id,
            author: lg.author || 'Kỹ thuật',
            stage: lg.stage || '',
            text: lg.text || '',
            created_at: lg.created_at || ''
        })),
        // Contractor's OWN labor compensation ONLY (never contract value or cost!)
        agreed_labor_price: agreedPrice,
        contractor_paid: paidAmount,
        contractor_remaining: Math.max(0, agreedPrice - paidAmount),
        contractor_payments: contractorPayments,
        updated_at: p.updated_at || p.created_at || null
    };
}

/**
 * STRICT ALLOWLIST — Single-project Magic Link for seasonal / ad-hoc workers.
 * ZERO financial figures at all (no labor fee, no contract value, no payments).
 */
function sanitizeProjectForMagicLink(p, handover = null) {
    if (!p) return null;
    const base = sanitizeProjectForAwardedContractor(p, null, handover);
    delete base.agreed_labor_price;
    delete base.contractor_paid;
    delete base.contractor_remaining;
    delete base.contractor_payments;
    delete base.contractor_terms;
    return {
        ...base,
        worker_label: (p.magic_link && p.magic_link.worker_label) || 'Đội thợ thi công',
        magic_link_expires_at: (p.magic_link && p.magic_link.expires_at) || null
    };
}

/**
 * Find matching team by phone or portal_customer_id
 */
function findTeamByPhone(phone) {
    const teams = readJSON(teamsFile);
    return teams.find(t => phonesMatch(t.phone, phone)) || null;
}

function findTeamForCustomer(customer) {
    if (!customer) return null;
    const teams = readJSON(teamsFile);
    const byCid = teams.find(t => t.portal_customer_id && Number(t.portal_customer_id) === Number(customer.id));
    if (byCid) return byCid;
    if (customer.phone) {
        const byPhone = teams.find(t => phonesMatch(t.phone, customer.phone));
        if (byPhone) return byPhone;
    }
    if (customer.email) {
        const em = String(customer.email).trim().toLowerCase();
        if (em) {
            const byEmail = teams.find(t => String(t.email || '').trim().toLowerCase() === em);
            if (byEmail) return byEmail;
        }
    }
    return null;
}

function isTeamPortalActive(team) {
    return Boolean(team && String(team.status || 'ACTIVE').toUpperCase() === 'ACTIVE' && team.portal_enabled !== false);
}

/**
 * Generate a 1-time activation / password-setup link for a contractor team (sent via Zalo)
 */
function createSetupLinkForTeam(teamId, actorName = 'Admin', options = {}) {
    const teams = readJSON(teamsFile);
    const idx = teams.findIndex(t => Number(t.id) === Number(teamId));
    if (idx === -1) return null;

    const rawToken = crypto.randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(); // 72h
    teams[idx].portal_setup_token_hash = sha256(rawToken);
    teams[idx].portal_setup_expires_at = expiresAt;
    teams[idx].portal_enabled = true;
    if (teams[idx].status === 'PENDING_APPROVAL') {
        teams[idx].status = 'ACTIVE';
        teams[idx].approved_by = actorName;
        teams[idx].approved_at = new Date().toISOString();
    }
    if (options.resetSessions) {
        teams[idx].portal_token_version = (Number(teams[idx].portal_token_version) || 1) + 1;
    }
    teams[idx].updated_at = new Date().toISOString();
    writeJSON(teamsFile, teams);

    const url = `${PORTAL_PUBLIC_URL}/?contractor_activate=${rawToken}`;
    const t = teams[idx];
    const zaloMessage = [
        `🔑 CẤP TÀI KHOẢN CỔNG NHÀ THẦU SUNGO`,
        `Đội thầu: ${t.name} (${t.code || ('TEAM-' + t.id)})`,
        `SĐT đăng nhập: ${t.phone || '(theo hồ sơ)'}`,
        `👉 Bấm link đặt mật khẩu trên App/Web SUNGO Shop (hiệu lực 72 giờ):`,
        url,
        `Sau khi đặt mật khẩu, anh/chị có thể xem Sàn Dự Án, nhận công trình, check-in GPS & nộp ảnh nghiệm thu trực tiếp trên SUNGO Shop.`
    ].join('\n');

    return {
        team: safeTeamErpDto(t),
        raw_token: rawToken,
        url,
        expires_at: expiresAt,
        zalo_message: zaloMessage
    };
}

/**
 * Create / refresh a single-project Magic Link + 4-digit PIN (for seasonal installers via Zalo)
 */
function createOrRefreshMagicLink(projectId, actorName = 'Admin', options = {}) {
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;

    const p = projects[idx];
    const rawToken = crypto.randomBytes(20).toString('hex');
    const pin = String(options.pin || '').replace(/\D/g, '').slice(0, 6) || String(Math.floor(1000 + Math.random() * 9000));
    const days = Math.min(90, Math.max(1, parseInt(options.expires_days, 10) || 30));
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const workerLabel = String(options.worker_label || p.assigned_contractor_name || 'Đội thợ thi công').trim().slice(0, 120);
    const url = `${PORTAL_PUBLIC_URL}/thi-cong/${rawToken}`;

    p.magic_link = {
        token_hash: sha256(rawToken),
        pin,
        worker_label: workerLabel,
        url,
        created_by: actorName,
        created_at: new Date().toISOString(),
        expires_at: expiresAt,
        revoked: false,
        last_used_at: null,
        submission_count: 0
    };
    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    p.project_logs.unshift({
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: 'THI_CONG',
        text: `[Link Nộp Ảnh Nhanh] Đã tạo link thi công gửi cho "${workerLabel}" (hạn ${days} ngày, tự khóa khi dự án hoàn tất).`,
        created_at: new Date().toISOString()
    });
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);

    const zaloMessage = [
        `📋 HỒ SƠ THI CÔNG DỰ ÁN: ${p.project_code} — ${p.project_name}`,
        `📍 Địa chỉ: ${p.address || [p.district, p.province_city].filter(Boolean).join(', ') || 'Xem trong link'}`,
        `⚡ Hệ thống: ${p.system_type || 'Hybrid'} ${p.capacity_kwp || 0} kWp${p.battery_kwh ? ` • Pin ${p.battery_kwh} kWh` : ''}`,
        `🔗 Link cập nhật tiến độ & chụp ảnh nghiệm thu (không cần đăng nhập):`,
        url,
        `🔐 Mã PIN mở hồ sơ: ${pin}`,
        `(Bấm link → nhập PIN để Check-in GPS, tick công việc, chụp ảnh hiện trường & lưu tài khoản App Inverter)`
    ].join('\n');

    return {
        url,
        pin,
        expires_at: expiresAt,
        worker_label: workerLabel,
        zalo_message: zaloMessage,
        magic_link_info: safeMagicLinkErpInfo(p)
    };
}

function revokeMagicLink(projectId, actorName = 'Admin') {
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;

    const p = projects[idx];
    if (p.magic_link) {
        p.magic_link.revoked = true;
        p.magic_link.revoked_at = new Date().toISOString();
        p.magic_link.revoked_by = actorName;
    }
    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    p.project_logs.unshift({
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: 'THI_CONG',
        text: '[Link Nộp Ảnh Nhanh] Đã thu hồi & khóa link nộp ảnh của dự án.',
        created_at: new Date().toISOString()
    });
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);
    return safeMagicLinkErpInfo(p);
}

/**
 * Find project by raw Magic Link token and verify active + PIN
 */
function findProjectByMagicToken(rawToken) {
    if (!rawToken || String(rawToken).length < 16) return null;
    const h = sha256(String(rawToken).trim());
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(p => p.magic_link && p.magic_link.token_hash === h);
    if (idx === -1) return null;
    return { projects, idx, project: projects[idx] };
}

function checkMagicLinkUsable(project) {
    if (!project || !project.magic_link) {
        return { ok: false, status: 404, error: 'Link thi công không tồn tại hoặc không hợp lệ.' };
    }
    if (String(project.status || '').toUpperCase() === 'COMPLETED') {
        return { ok: false, status: 403, code: 'PROJECT_COMPLETED', error: 'Dự án đã hoàn tất nghiệm thu — Link nộp ảnh đã tự động khóa để bảo mật thông tin khách hàng.' };
    }
    if (project.magic_link.revoked) {
        return { ok: false, status: 403, code: 'LINK_REVOKED', error: 'Link nộp ảnh này đã bị công ty thu hồi.' };
    }
    if (project.magic_link.expires_at && new Date(project.magic_link.expires_at).getTime() < Date.now()) {
        return { ok: false, status: 403, code: 'LINK_EXPIRED', error: 'Link nộp ảnh đã hết hạn. Vui lòng liên hệ quản lý dự án SUNGO để cấp link mới.' };
    }
    return { ok: true };
}

// ============================================================================
// SHARED PROJECT EXECUTION MUTATIONS (Auto-sync directly into ERP Quản Lý Dự Án)
// ============================================================================
function applyProjectCheckin(projectId, actorName, { gps, address, note, photo_url }, sourceTag = 'CONTRACTOR') {
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;
    const p = projects[idx];

    const checkinRecord = {
        timestamp: new Date().toISOString(),
        gps: String(gps || '').trim() || 'Chưa cấp tọa độ GPS',
        address: String(address || p.address || '').trim(),
        photo_url: String(photo_url || '').trim(),
        note: String(note || 'Đội thợ đã có mặt tại hiện trường thi công.').trim(),
        actor: actorName
    };

    p.checkin_data = checkinRecord;
    if (['ASSIGNED', 'NEW', 'OPEN_BIDDING'].includes(String(p.status || '').toUpperCase())) {
        p.status = 'IN_PROGRESS';
    }
    if (!p.progress || Number(p.progress) < 10) {
        p.progress = 10;
    }
    if (!Array.isArray(p.survey_photos)) p.survey_photos = [];
    if (photo_url && !p.survey_photos.some(ph => (typeof ph === 'string' ? ph : ph.url) === photo_url)) {
        p.survey_photos.push({
            url: photo_url,
            name: 'Ảnh Check-in Hiện Trường',
            caption: checkinRecord.note,
            stage: 'THI_CONG',
            source: sourceTag,
            uploaded_at: new Date().toISOString()
        });
    }
    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    p.project_logs.unshift({
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: 'THI_CONG',
        text: `[Check-in GPS: ${checkinRecord.gps}] ${checkinRecord.note}`,
        created_at: new Date().toISOString()
    });
    if (sourceTag === 'MAGIC_LINK' && p.magic_link) {
        p.magic_link.last_used_at = new Date().toISOString();
        p.magic_link.submission_count = (Number(p.magic_link.submission_count) || 0) + 1;
    }
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);
    return p;
}

function applyProjectChecklistToggle(projectId, actorName, itemIndex, checked, sourceTag = 'CONTRACTOR') {
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;
    const p = projects[idx];
    const list = getChecklistForProject(p);
    const i = parseInt(itemIndex, 10);
    if (!Number.isInteger(i) || i < 0 || i >= list.length) return null;

    const isDone = Boolean(checked);
    list[i] = {
        ...list[i],
        done: isDone,
        done_by: isDone ? actorName : '',
        done_at: isDone ? new Date().toISOString() : ''
    };
    p.checklist = list;
    const doneCnt = list.filter(x => x.done).length;
    const pct = list.length > 0 ? Math.round((doneCnt / list.length) * 100) : 0;
    p.progress = pct;
    if (pct === 100 && p.status !== 'COMPLETED') {
        p.status = 'UNDER_INSPECTION';
    } else if (pct > 0 && ['NEW', 'OPEN_BIDDING', 'ASSIGNED'].includes(String(p.status || '').toUpperCase())) {
        p.status = 'IN_PROGRESS';
    }
    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    p.project_logs.unshift({
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: pct === 100 ? 'NGHIEM_THU' : 'THI_CONG',
        text: `[${isDone ? 'Hoàn thành' : 'Bỏ tích'}] ${list[i].title} (Tiến độ: ${pct}%)`,
        created_at: new Date().toISOString()
    });
    if (sourceTag === 'MAGIC_LINK' && p.magic_link) {
        p.magic_link.last_used_at = new Date().toISOString();
        p.magic_link.submission_count = (Number(p.magic_link.submission_count) || 0) + 1;
    }
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);
    return p;
}

function applyProjectPhoto(projectId, actorName, { url, stage, caption, name }, sourceTag = 'CONTRACTOR') {
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;
    const p = projects[idx];
    const allowedStages = ['KHAO_SAT', 'VAT_TU', 'THI_CONG', 'NGHIEM_THU'];
    const safeStage = allowedStages.includes(String(stage || '').toUpperCase()) ? String(stage).toUpperCase() : 'THI_CONG';
    const stageLabels = { KHAO_SAT: 'Ảnh Khảo Sát', VAT_TU: 'Ảnh Vật Tư', THI_CONG: 'Ảnh Thi Công', NGHIEM_THU: 'Ảnh Nghiệm Thu' };

    if (!Array.isArray(p.survey_photos)) p.survey_photos = [];
    const photoItem = {
        url: String(url || '').trim(),
        name: String(name || caption || stageLabels[safeStage]).trim().slice(0, 140),
        caption: String(caption || name || stageLabels[safeStage]).trim().slice(0, 200),
        stage: safeStage,
        source: sourceTag,
        uploaded_by: actorName,
        uploaded_at: new Date().toISOString()
    };
    p.survey_photos.push(photoItem);

    if (['NEW', 'OPEN_BIDDING', 'ASSIGNED'].includes(String(p.status || '').toUpperCase())) {
        p.status = 'IN_PROGRESS';
    }
    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    p.project_logs.unshift({
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: safeStage,
        text: `[Tải ảnh ${stageLabels[safeStage]}] ${photoItem.caption}`,
        created_at: new Date().toISOString()
    });
    if (sourceTag === 'MAGIC_LINK' && p.magic_link) {
        p.magic_link.last_used_at = new Date().toISOString();
        p.magic_link.submission_count = (Number(p.magic_link.submission_count) || 0) + 1;
    }
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);
    return { project: p, photo: photoItem };
}

function applyProjectHandover(projectId, actorName, b = {}, sourceTag = 'CONTRACTOR') {
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;
    const p = projects[idx];

    let handovers = readJSON(handoverFile);
    const existing = handovers.find(h => Number(h.project_id) === Number(projectId)) || {};
    handovers = handovers.filter(h => Number(h.project_id) !== Number(projectId));

    const newHo = {
        id: existing.id || (handovers.length > 0 ? Math.max(...handovers.map(d => Number(d.id) || 0)) + 1 : 1),
        project_id: Number(projectId),
        app_name: b.app_name !== undefined ? String(b.app_name).trim() : (existing.app_name || ''),
        app_account: b.app_account !== undefined ? String(b.app_account).trim() : (existing.app_account || ''),
        app_password: b.app_password !== undefined ? String(b.app_password).trim() : (existing.app_password || ''),
        app_status: b.app_status || existing.app_status || 'HOẠT ĐỘNG MƯỢT MÀ',
        img_panels: b.img_panels || existing.img_panels || '',
        img_cabinet: b.img_cabinet || existing.img_cabinet || '',
        img_inverter: b.img_inverter || existing.img_inverter || '',
        img_battery: b.img_battery || existing.img_battery || '',
        img_wiring: b.img_wiring || existing.img_wiring || '',
        img_app: b.img_app || existing.img_app || '',
        updated_at: new Date().toISOString()
    };
    handovers.push(newHo);
    writeJSON(handoverFile, handovers);

    if (newHo.app_name || newHo.app_account || newHo.app_password) {
        p.app_monitor = {
            app_name: newHo.app_name,
            app_account: newHo.app_account,
            app_password: newHo.app_password,
            app_status: newHo.app_status
        };
    }

    if (!Array.isArray(p.survey_photos)) p.survey_photos = [];
    const hoImgs = [
        { url: b.img_panels, name: 'Ảnh Nghiệm Thu Tấm Pin' },
        { url: b.img_cabinet, name: 'Ảnh Nghiệm Thu Tủ Điện' },
        { url: b.img_inverter, name: 'Ảnh Nghiệm Thu Inverter' },
        { url: b.img_battery, name: 'Ảnh Nghiệm Thu Pin Lưu Trữ' },
        { url: b.img_wiring, name: 'Ảnh Nghiệm Thu Đi Dây & Tiếp Địa' },
        { url: b.img_app, name: 'Ảnh Nghiệm Thu App Giám Sát' }
    ];
    for (const hi of hoImgs) {
        if (hi.url && !p.survey_photos.some(ph => (typeof ph === 'string' ? ph : ph.url) === hi.url)) {
            p.survey_photos.push({
                url: hi.url,
                name: hi.name,
                caption: hi.name,
                stage: 'NGHIEM_THU',
                source: sourceTag,
                uploaded_by: actorName,
                uploaded_at: new Date().toISOString()
            });
        }
    }

    if (b.request_inspection) {
        if (Number(p.progress || 0) < 90) p.progress = 90;
        if (p.status !== 'COMPLETED') p.status = 'UNDER_INSPECTION';
    }

    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    const notePart = b.note ? ` • Ghi chú: ${String(b.note).trim()}` : '';
    const appPart = newHo.app_name ? ` • App: ${newHo.app_name} (${newHo.app_account || '---'})` : '';
    p.project_logs.unshift({
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: 'NGHIEM_THU',
        text: `[Cập nhật bàn giao / App Inverter]${appPart}${notePart}${b.request_inspection ? ' • Đã gửi yêu cầu nghiệm thu!' : ''}`,
        created_at: new Date().toISOString()
    });

    if (sourceTag === 'MAGIC_LINK' && p.magic_link) {
        p.magic_link.last_used_at = new Date().toISOString();
        p.magic_link.submission_count = (Number(p.magic_link.submission_count) || 0) + 1;
    }
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);
    return { project: p, handover: newHo };
}

function applyProjectLogNote(projectId, actorName, text, stage = 'THI_CONG', sourceTag = 'CONTRACTOR') {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return null;
    const projects = readJSON(dbFile);
    const idx = projects.findIndex(x => Number(x.id) === Number(projectId));
    if (idx === -1) return null;
    const p = projects[idx];
    if (!Array.isArray(p.project_logs)) p.project_logs = [];
    const entry = {
        id: 'LOG-' + Date.now(),
        author: actorName,
        stage: stage || 'THI_CONG',
        text: clean,
        created_at: new Date().toISOString()
    };
    p.project_logs.unshift(entry);
    if (sourceTag === 'MAGIC_LINK' && p.magic_link) {
        p.magic_link.last_used_at = new Date().toISOString();
        p.magic_link.submission_count = (Number(p.magic_link.submission_count) || 0) + 1;
    }
    p.updated_at = new Date().toISOString();
    projects[idx] = p;
    writeJSON(dbFile, projects);
    return { project: p, log: entry };
}

module.exports = {
    dbFile,
    teamsFile,
    bidsFile,
    handoverFile,
    PORTAL_PUBLIC_URL,
    DEFAULT_CHECKLIST,
    readJSON,
    writeJSON,
    sha256,
    normalizePhoneDigits,
    phoneVariants,
    phonesMatch,
    getChecklistForProject,
    safeTeamErpDto,
    safeTeamPublicDto,
    safeMagicLinkErpInfo,
    sanitizeProjectForMarketplace,
    sanitizeProjectForAwardedContractor,
    sanitizeProjectForMagicLink,
    findTeamByPhone,
    findTeamForCustomer,
    isTeamPortalActive,
    createSetupLinkForTeam,
    createOrRefreshMagicLink,
    revokeMagicLink,
    findProjectByMagicToken,
    checkMagicLinkUsable,
    applyProjectCheckin,
    applyProjectChecklistToggle,
    applyProjectPhoto,
    applyProjectHandover,
    applyProjectLogNote
};
