const cron = require('node-cron');
const pool = require('../config/database.js');
const companyContext = require('./companyContext.service.js');
const emailInvoiceService = require('./emailInvoice.service.js');
const notificationService = require('./notification.service.js');

/**
 * BỘ LẬP LỊCH TỰ ĐỘNG KÉO HÓA ĐƠN ĐẦU VÀO TỪ ZOHO MAIL MỖI NGÀY (ĐA PHÁP NHÂN)
 * - Quét theo đúng múi giờ Việt Nam (GMT+7 / Asia/Ho_Chi_Minh).
 * - Hỗ trợ song song cả Hội sở (HQ) và toàn bộ Công ty con / Chi nhánh có cấu hình hộp thư riêng.
 * - Có cơ chế bắt kịp (catch-up 15 phút) nếu server vừa khởi động lại đúng phút chạy lịch,
 *   và chống chạy trùng theo từng khung (companyCode + YYYY-MM-DD HH:mm).
 * - Chỉ gửi chuông thông báo cho Admin / Kế toán khi thực sự có hóa đơn mới hoặc bổ sung được XML/PDF.
 */

const runningCompanies = new Set();
const executedSlots = new Set(); // "CODE|YYYY-MM-DD HH:mm"
let cronTask = null;

function getVnNowParts(now = new Date()) {
    const vn = new Date(now.getTime() + 7 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const ymd = `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`;
    const hh = vn.getUTCHours();
    const mm = vn.getUTCMinutes();
    const hhmm = `${pad(hh)}:${pad(mm)}`;
    return { vn, ymd, hh, mm, hhmm, totalMinutes: hh * 60 + mm };
}

function getInputInvoicesPuller() {
    const mod = require('../api/input-invoices.route.js');
    if (typeof mod.executeEmailInvoicePull !== 'function') {
        throw new Error('executeEmailInvoicePull chưa sẵn sàng trong input-invoices.route.js');
    }
    return mod.executeEmailInvoicePull;
}

function computeLookbackRange(lookbackDays = 7, now = new Date()) {
    const days = emailInvoiceService.normalizeLookbackDays(lookbackDays);
    const vnNowMs = now.getTime() + 7 * 3600 * 1000;
    const toYmd = new Date(vnNowMs).toISOString().slice(0, 10);
    const fromYmd = new Date(vnNowMs - Math.max(0, days - 1) * 86400 * 1000).toISOString().slice(0, 10);
    return { fromDate: fromYmd, toDate: toYmd, lookbackDays: days };
}

/**
 * Chạy kéo hóa đơn Zoho Mail trong ngữ cảnh công ty hiện tại (đã bọc pool.runWithCompany hoặc request HTTP)
 */
async function runPullForActiveContext({
    companyCode = 'HQ',
    companyName = 'SUNGO Hội Sở',
    isHq = true,
    slotKey = null,
    trigger = 'AUTO_DAILY',
    actor = 'Lịch Tự Động Zoho Mail'
} = {}) {
    const lockKey = String(companyCode || 'HQ').toUpperCase();
    if (runningCompanies.has(lockKey)) {
        return { skipped: true, reason: 'ALREADY_RUNNING' };
    }
    runningCompanies.add(lockKey);
    const startedAt = new Date();
    try {
        const cfg = await emailInvoiceService.getConfig();
        if (!cfg.is_configured) {
            return { skipped: true, reason: 'NOT_CONFIGURED' };
        }
        const { fromDate, toDate, lookbackDays } = computeLookbackRange(cfg.auto_sync_lookback_days, startedAt);
        const executePull = getInputInvoicesPuller();

        const res = await executePull({
            fromDate,
            toDate,
            folder: cfg.folder,
            maxEmails: 250,
            actor,
            isAuto: true
        });

        const inserted = Number(res.inserted_count || 0);
        const enriched = Number(res.enriched_count || 0);
        const skipped = Number(res.skipped_count || 0);
        const totalEmails = Number(res.total_in_range || 0);
        const extracted = Number(res.extracted_count || 0);
        const summary = `Quét ${totalEmails} email (${fromDate} → ${toDate}): tìm ${extracted} HĐ XML — thêm mới ${inserted}, bổ sung ${enriched}, đã có ${skipped}`;

        const entry = {
            ran_at: new Date().toISOString(),
            trigger,
            slot: slotKey || null,
            range: `${fromDate} → ${toDate}`,
            lookback_days: lookbackDays,
            total_emails: totalEmails,
            extracted,
            inserted,
            enriched,
            skipped,
            status: 'OK',
            summary
        };
        const nextHistory = [entry, ...(Array.isArray(cfg.auto_sync_history) ? cfg.auto_sync_history : [])].slice(0, 10);

        await emailInvoiceService.saveConfig({
            auto_sync_last_run_at: entry.ran_at,
            auto_sync_last_slot: slotKey || cfg.auto_sync_last_slot,
            auto_sync_last_status: 'OK',
            auto_sync_last_summary: summary,
            auto_sync_history: nextHistory
        });

        console.log(`📩 [EmailInvoiceCron][${lockKey}] ${summary}`);

        // Chỉ báo chuông nội bộ khi có hóa đơn mới hoặc bổ sung XML/PDF mới (tránh làm phiền khi = 0)
        if ((inserted > 0 || enriched > 0) && isHq) {
            try {
                await notificationService.createNotification({
                    type: 'ACCOUNTING',
                    title: `📩 Tự động kéo HĐ Zoho Mail (${companyName}): +${inserted} mới${enriched > 0 ? `, bổ sung ${enriched}` : ''}`,
                    body: summary,
                    link: '#accounting-input-vat',
                    sender_id: null,
                    sender_name: 'Lịch Tự Động Zoho Mail',
                    target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'KE_TOAN', 'KE_TOAN_TRUONG'],
                    data: {
                        company_code: lockKey,
                        inserted_count: inserted,
                        enriched_count: enriched,
                        range: `${fromDate} → ${toDate}`
                    }
                });
            } catch (_) {}
        }

        return {
            success: true,
            company_code: lockKey,
            ...res,
            summary,
            history_entry: entry
        };
    } catch (err) {
        const errMsg = String(err?.message || err || 'Lỗi không xác định');
        console.error(`⚠️ [EmailInvoiceCron][${lockKey}] Lỗi kéo hóa đơn tự động:`, errMsg);
        try {
            const cfg = await emailInvoiceService.getConfig();
            const entry = {
                ran_at: new Date().toISOString(),
                trigger,
                slot: slotKey || null,
                status: 'ERROR',
                summary: errMsg.slice(0, 260)
            };
            const nextHistory = [entry, ...(Array.isArray(cfg.auto_sync_history) ? cfg.auto_sync_history : [])].slice(0, 10);
            await emailInvoiceService.saveConfig({
                auto_sync_last_run_at: entry.ran_at,
                auto_sync_last_slot: slotKey || cfg.auto_sync_last_slot,
                auto_sync_last_status: 'ERROR',
                auto_sync_last_summary: `Lỗi: ${errMsg.slice(0, 240)}`,
                auto_sync_history: nextHistory
            });
        } catch (_) {}
        return { success: false, company_code: lockKey, error: errMsg };
    } finally {
        runningCompanies.delete(lockKey);
    }
}

async function listTargetCompanies() {
    const targets = [
        { code: 'HQ', name: 'SUNGO Hội Sở', dbName: pool.hqDbName, is_hq: true }
    ];
    try {
        const all = await companyContext.listAllCompanies();
        for (const c of (Array.isArray(all) ? all : [])) {
            if (!c || c.is_hq || c.is_active === false || !c.db_name) continue;
            targets.push({
                code: String(c.code || '').toUpperCase(),
                name: c.short_name || c.name || c.code,
                dbName: c.db_name,
                is_hq: false
            });
        }
    } catch (e) {
        console.warn('[EmailInvoiceCron] Không đọc được danh sách công ty con:', e.message);
    }
    return targets;
}

/**
 * Kiểm tra lịch chạy mỗi phút cho toàn bộ các công ty (HQ + các Chi nhánh)
 */
async function tick() {
    const now = new Date();
    const { ymd, totalMinutes } = getVnNowParts(now);

    // Dọn cache slot của các ngày cũ (chỉ giữ hôm nay)
    if (executedSlots.size > 100) {
        for (const k of executedSlots) {
            if (!k.includes(`|${ymd} `)) executedSlots.delete(k);
        }
    }

    const targets = await listTargetCompanies();
    for (const comp of targets) {
        if (runningCompanies.has(comp.code)) continue;
        try {
            await pool.runWithCompany(
                comp.is_hq ? null : { code: comp.code, dbName: comp.dbName, is_hq: false, name: comp.name },
                async () => {
                    const cfg = await emailInvoiceService.getConfig();
                    if (!cfg.is_configured || !cfg.auto_sync_enabled) return;

                    const times = emailInvoiceService.normalizeAutoSyncTimes(cfg.auto_sync_times);
                    const lastSavedSlot = String(cfg.auto_sync_last_slot || '').trim();

                    // Tìm mốc giờ khớp hiện tại (hoặc vừa qua trong vòng 15 phút nếu server vừa restart)
                    let matchedSlot = null;
                    for (const t of times) {
                        const [hh, mm] = t.split(':').map(Number);
                        const slotMin = hh * 60 + mm;
                        const slotKey = `${ymd} ${t}`;
                        const memKey = `${comp.code}|${slotKey}`;
                        if (totalMinutes >= slotMin && totalMinutes <= slotMin + 15) {
                            if (lastSavedSlot !== slotKey && !executedSlots.has(memKey)) {
                                matchedSlot = { slotKey, memKey };
                                break;
                            }
                        }
                    }

                    if (!matchedSlot) return;
                    executedSlots.add(matchedSlot.memKey);
                    await runPullForActiveContext({
                        companyCode: comp.code,
                        companyName: comp.name,
                        isHq: comp.is_hq,
                        slotKey: matchedSlot.slotKey,
                        trigger: 'AUTO_DAILY',
                        actor: `Lịch Tự Động (${matchedSlot.slotKey.slice(-5)})`
                    });
                }
            );
        } catch (err) {
            console.warn(`[EmailInvoiceCron][${comp.code}] Tick error:`, err.message);
        }
    }
}

function start() {
    if (cronTask) return;
    cronTask = cron.schedule('* * * * *', () => {
        tick().catch(err => console.warn('[EmailInvoiceCron] Unhandled tick error:', err.message));
    }, {
        timezone: 'Asia/Ho_Chi_Minh'
    });
    // Kiểm tra bắt kịp 1 lần sau khi server ổn định 20 giây
    setTimeout(() => {
        tick().catch(() => {});
    }, 20000).unref?.();
    console.log('📩 Bộ lập lịch tự động kéo Hóa đơn đầu vào Zoho Mail mỗi ngày đã kích hoạt (GMT+7)');
}

function stop() {
    if (cronTask) {
        try { cronTask.stop(); } catch (_) {}
        cronTask = null;
    }
}

module.exports = {
    start,
    stop,
    tick,
    runPullForActiveContext,
    computeLookbackRange
};
