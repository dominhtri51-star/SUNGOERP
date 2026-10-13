const cron = require('node-cron');
const pool = require('../../config/database');
const { CONFIG } = require('./config');
const { debtService, localDate } = require('./debt-service');
const { zaloService } = require('./zalo-service');

class CronService {
  constructor() {
    this.task = null;
    this.io = null;
    this.running = false;
  }

  setSocketIO(io) {
    this.io = io;
  }

  start() {
    if (this.task) return;
    this.task = cron.schedule('* * * * *', () => this.checkAndRunAutoReminders());
    console.log('⏰ Bộ lập lịch nhắc nợ tự động Zalo đã kích hoạt');
  }

  notify(type, title, message) {
    this.io?.to('role:admin').to('role:accountant').emit('system_notification', { type, title, message });
  }

  async pickDebts(st, force) {
    const todayStr = localDate();
    const today = new Date(todayStr + 'T00:00:00');
    const { rows: debts } = await pool.query(`SELECT * FROM zalo_debts WHERE remaining_amount > 0 AND status != 'paid' ORDER BY due_date ASC`);
    const perAccount = new Map();
    const jobs = [];
    let skippedOffline = 0;

    for (const debt of debts) {
      if (debt.last_reminded_at && String(debt.last_reminded_at).slice(0, 10) === todayStr) continue;

      const diffDays = Math.round((new Date(String(debt.due_date).slice(0, 10) + 'T00:00:00') - today) / 86400000);
      let type = null;
      if (diffDays === st.remind_before_days) type = 'before';
      else if (diffDays === 0) type = 'due';
      else if (diffDays < 0 && (force || Math.abs(diffDays) % st.overdue_interval_days === 0)) type = 'overdue';
      if (!type) continue;

      const effectiveAccountId = st.reminder_zalo_account_id || debt.zalo_account_id;
      if (!zaloService.isConnected(effectiveAccountId)) { skippedOffline++; continue; }
      const n = perAccount.get(effectiveAccountId) || 0;
      if (n >= CONFIG.ZALO_AUTO_MAX_PER_RUN) continue;
      perAccount.set(effectiveAccountId, n + 1);
      jobs.push({ debt, type });
    }
    return { jobs, skippedOffline };
  }

  async checkAndRunAutoReminders(force = false) {
    if (this.running) return { success: false, error: 'Đang có đợt nhắc nợ khác chạy nền, vui lòng đợi.' };

    const st = await debtService.getSettings();
    if (!st || (!st.is_auto_enabled && !force)) return { success: true, remindedCount: 0 };
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (!force && hm !== st.remind_time) return { success: true, remindedCount: 0 };
    if (!String(st.bank_info || '').trim()) {
      this.notify('warning', 'Chưa thể nhắc nợ', 'Chưa cấu hình thông tin chuyển khoản trong Cài đặt.');
      return { success: false, error: 'Chưa cấu hình thông tin chuyển khoản (STK) trong Cài đặt.' };
    }

    const { jobs, skippedOffline } = await this.pickDebts(st, force);
    if (!jobs.length) return { success: true, remindedCount: 0, skippedOffline };

    this.running = true;
    (async () => {
      let ok = 0, fail = 0;
      for (const { debt, type } of jobs) {
        try {
          await debtService.sendReminder(debt.id, { staff: { id: 'cron-bot', name: 'Bot nhắc nợ tự động' }, templateType: type, priority: 'auto' });
          ok++;
        } catch (err) {
          fail++;
          console.error(`[Cron] Lỗi nhắc nợ đơn ${debt.order_code}:`, err.message);
        }
      }
      this.notify(fail ? 'warning' : 'info', 'Tự động nhắc công nợ Zalo', `Đã gửi ${ok} tin nhắc nợ${fail ? `, lỗi ${fail}` : ''}.`);
    })().finally(() => { this.running = false; });

    return { success: true, remindedCount: jobs.length, queued: true, skippedOffline };
  }
}

const cronService = new CronService();
module.exports = { cronService };
