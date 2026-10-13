const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const sharp = require('sharp');
const { Zalo, ThreadType, Reactions } = require('zca-js');
const pool = require('../../config/database');
const { v4: uuidv4 } = require('uuid');
const { encryptData, decryptData, decryptDataEx } = require('./crypto-service');
const { CONFIG } = require('./config');
const { staffIdsForZalo, zaloAccessMap } = require('./auth-middleware');
const googleDriveService = require('../googleDrive.service');

const SAFE_ACCOUNT_COLS = 'id, name, phone, avatar, status, last_error, locked_by, created_at';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

const KICK_CODES = new Set([3000, 3003]); // DuplicateConnection, KickConnection

class SendQueue {
  constructor(limits) {
    this.limits = limits;
    this.chain = Promise.resolve();
    this.lastSentAt = 0;
    this.sentTimes = [];
    this.pending = 0;
  }

  /** gap: [min,max] ms giãn cách so với tin trước */
  push(fn, gap) {
    if (this.pending >= this.limits.maxPending) {
      return Promise.reject(userError('Hàng đợi gửi tin đang quá tải, vui lòng thử lại sau ít phút.'));
    }
    this.pending++;
    const job = this.chain.then(async () => {
      const hourAgo = Date.now() - 3600_000;
      this.sentTimes = this.sentTimes.filter(t => t > hourAgo);
      if (this.sentTimes.length >= this.limits.perHour) {
        throw userError(`Tài khoản Zalo đã gửi ${this.limits.perHour} tin trong 1 giờ qua. Tạm dừng để tránh bị Zalo khoá.`);
      }
      const wait = this.lastSentAt + rand(gap[0], gap[1]) - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await fn();
      } finally {
        this.lastSentAt = Date.now();
        this.sentTimes.push(this.lastSentAt);
      }
    });
    this.chain = job.catch(() => {}).finally(() => { this.pending--; });
    return job;
  }
}

class ZaloService {
  constructor() {
    this.io = null;
    /** accountId -> { api, ownId, queue, reconnectTries, heartbeatTimer } */
    this.live = new Map();
    /** accountId -> { status, qr, scannedName, error, abort } */
    this.logins = new Map();
    /** Tin do chính hệ thống gửi, chờ bản "echo" từ Zalo để không lưu trùng */
    this.echoes = new Map();
    /** ID duy nhất của instance Node.js này để khoá kết nối phân tán trên Cloud Run */
    this.instanceId = `${process.pid}_${os.hostname()}_${crypto.randomBytes(4).toString('hex')}`;
    this.isWorkerMode = false;
  }

  isWebOnly() {
    if (this.isWorkerMode || process.env.IS_ZALO_WORKER === 'true') return false;
    return process.env.ZALO_LISTENER === 'off' || !!process.env.K_SERVICE;
  }

  setSocketIO(io) {
    this.io = io;
  }

  async emitForZalo(accountId, event, payload) {
    if (!this.io) return;
    let target = this.io.to('role:admin');
    const staffIds = await staffIdsForZalo(accountId);
    for (const id of staffIds) target = target.to(`staff:${id}`);
    target.emit(event, payload);
  }

  async emitForCustomer(customerId, event, payload) {
    const { rows } = await pool.query('SELECT zalo_account_id FROM zalo_customers WHERE id = $1', [customerId]);
    if (rows.length) await this.emitForZalo(rows[0].zalo_account_id, event, payload);
  }

  emitAll(event, payload) {
    this.io?.to('authenticated').emit(event, payload);
  }

  emitManagers(event, payload) {
    this.io?.to('role:admin').emit(event, payload);
  }

  notify(type, title, message, accountId = null) {
    if (accountId) this.emitForZalo(accountId, 'system_notification', { type, title, message });
    else this.emitManagers('system_notification', { type, title, message });
  }

  /* ------------------------------ Distributed Locking ------------------------------ */
  async acquireLock(accountId) {
    if (this.isWebOnly()) {
      return false;
    }
    try {
      const { rows } = await pool.query(`
        UPDATE zalo_accounts
        SET locked_by = $1, locked_at = NOW(), heartbeat_at = NOW()
        WHERE id = $2 AND (locked_by IS NULL OR locked_by = $1 OR heartbeat_at < NOW() - INTERVAL '45 seconds')
        RETURNING id, name
      `, [this.instanceId, accountId]);
      return rows.length > 0;
    } catch (e) {
      console.error('[Zalo Lock] Lỗi khi nhận khoá:', e.message);
      return false;
    }
  }

  async releaseLock(accountId) {
    try {
      await pool.query(`
        UPDATE zalo_accounts
        SET locked_by = NULL, locked_at = NULL, heartbeat_at = NULL
        WHERE id = $1 AND locked_by = $2
      `, [accountId, this.instanceId]);
    } catch (e) {
      console.error('[Zalo Lock] Lỗi khi nhả khoá:', e.message);
    }
  }

  startHeartbeat(accountId) {
    return setInterval(async () => {
      try {
        await pool.query(`
          UPDATE zalo_accounts
          SET heartbeat_at = NOW(), status = 'connected'
          WHERE id = $1 AND locked_by = $2
        `, [accountId, this.instanceId]);
      } catch (e) {
        console.warn(`[Zalo Lock Heartbeat] Lỗi cập nhật ${accountId}:`, e.message);
      }
    }, 15000);
  }

  /* ------------------------------ Accounts ------------------------------ */
  async getAccounts(staff) {
    const access = await zaloAccessMap(staff);
    const { rows } = await pool.query(`
      SELECT a.id, a.name, a.phone, a.avatar,
        CASE WHEN a.locked_by IS NOT NULL AND a.heartbeat_at > NOW() - INTERVAL '45 seconds' THEN 'connected' ELSE a.status END AS status,
        a.last_error, a.locked_by, a.created_at,
        o.user_id AS owner_staff_id, u.full_name AS owner_name,
        (SELECT COUNT(*) FROM zalo_customers c WHERE c.zalo_account_id = a.id) AS customer_count,
        (SELECT COUNT(*) FROM zalo_customers c WHERE c.zalo_account_id = a.id AND c.unread_count > 0) AS unread_chats
      FROM zalo_accounts a
      LEFT JOIN zalo_staff_access o ON o.zalo_account_id = a.id AND o.level = 'owner'
      LEFT JOIN users u ON u.id = o.user_id
      ORDER BY a.created_at ASC
    `);
    const rank = { owner: 0, admin: 1, chat: 2, view: 3 };
    return rows
      .filter(a => access.has(a.id))
      .map(a => ({ ...a, my_level: access.get(a.id) }))
      .sort((x, y) => (rank[x.my_level] || 9) - (rank[y.my_level] || 9));
  }

  async getSafeAccount(id) {
    const { rows } = await pool.query(`SELECT ${SAFE_ACCOUNT_COLS} FROM zalo_accounts WHERE id = $1`, [id]);
    return rows[0] || null;
  }

  async setStatus(accountId, status, lastError = null) {
    // Nếu đang ở chế độ Web-only và tài khoản đang có Worker giữ kết nối với heartbeat gần nhất -> không ghi đè disconnected
    if (this.isWebOnly() && (status === 'disconnected' || status === 'connecting')) {
      const { rows } = await pool.query('SELECT locked_by, heartbeat_at FROM zalo_accounts WHERE id = $1', [accountId]);
      if (rows.length && rows[0].locked_by && rows[0].heartbeat_at && new Date(rows[0].heartbeat_at) > new Date(Date.now() - 45_000)) {
        return;
      }
    }
    await pool.query(
      `UPDATE zalo_accounts SET status = $1, last_error = $2, updated_at = NOW() WHERE id = $3`,
      [status, lastError, accountId]
    );
    this.emitAll('account_updated', { id: accountId, status });
  }

  isConnected(accountId) {
    return this.live.has(accountId);
  }

  newClient() {
    return new Zalo({
      selfListen: true,
      checkUpdate: false,
      logging: false,
      imageMetadataGetter: async (filePath) => {
        try {
          const data = await fs.promises.readFile(filePath);
          const metadata = await sharp(data).metadata();
          return {
            height: metadata.height || 800,
            width: metadata.width || 800,
            size: metadata.size || data.length
          };
        } catch (err) {
          const stats = await fs.promises.stat(filePath).catch(() => ({ size: 50000 }));
          return {
            height: 800,
            width: 800,
            size: stats.size || 50000
          };
        }
      }
    });
  }

  async startQRLogin(accountId, name, ownerStaffId = null, grantedBy = null) {
    const isNew = !accountId;
    if (!accountId) {
      if (ownerStaffId) {
        const uid = parseInt(String(ownerStaffId).replace(/^erp-/, ''), 10);
        const { rows: ownCheck } = await pool.query("SELECT 1 FROM zalo_staff_access WHERE user_id = $1 AND level = 'owner'", [uid]);
        if (ownCheck.length > 0) {
          throw userError('Nhân viên này đã có tài khoản Zalo riêng. Mỗi nhân viên chỉ được 1 Zalo.');
        }
      }
      accountId = 'zalo-' + uuidv4().slice(0, 8);
      await pool.query(`
        INSERT INTO zalo_accounts (id, name, phone, avatar, status, created_at, updated_at)
        VALUES ($1, $2, '', '', 'connecting', NOW(), NOW())
      `, [accountId, name || 'Tài khoản Zalo mới']);
      if (ownerStaffId) {
        const uid = parseInt(String(ownerStaffId).replace(/^erp-/, ''), 10);
        const granter = grantedBy ? parseInt(String(grantedBy).replace(/^erp-/, ''), 10) : null;
        await pool.query(
          "INSERT INTO zalo_staff_access (user_id, zalo_account_id, level, granted_by) VALUES ($1, $2, 'owner', $3) ON CONFLICT DO NOTHING",
          [uid, accountId, granter]
        );
      }
    } else {
      const safeAcc = await this.getSafeAccount(accountId);
      if (!safeAcc) throw userError('Không tìm thấy tài khoản Zalo');
    }

    if (this.live.has(accountId)) throw userError('Tài khoản này đang kết nối, hãy ngắt kết nối trước.');

    this.logins.get(accountId)?.abort?.();
    const state = { status: 'connecting', qr: null, scannedName: null, error: null, abort: null };
    this.logins.set(accountId, state);
    await this.setStatus(accountId, 'connecting');

    const zalo = this.newClient();
    let creds = null;
    zalo.loginQR({}, ev => {
      if (ev.actions?.abort) state.abort = ev.actions.abort;
      switch (ev.type) {
        case 0: // QRCodeGenerated
          state.status = 'qr_ready';
          state.qr = 'data:image/png;base64,' + ev.data.image;
          this.setStatus(accountId, 'qr_ready').catch(() => {});
          break;
        case 1: // QRCodeExpired
          state.status = 'expired';
          state.qr = null;
          state.error = 'Mã QR đã hết hạn. Bấm "Tạo mã mới".';
          ev.actions.abort();
          break;
        case 2: // QRCodeScanned
          state.status = 'scanned';
          state.scannedName = ev.data.display_name;
          break;
        case 3: // QRCodeDeclined
          state.status = 'declined';
          state.error = 'Bạn đã từ chối đăng nhập trên điện thoại.';
          break;
        case 4: // GotLoginInfo
          creds = { imei: ev.data.imei, cookie: ev.data.cookie, userAgent: ev.data.userAgent };
          break;
      }
    }).then(async api => {
      if (!creds) throw userError('Không nhận được thông tin phiên đăng nhập');
      await this.saveSession(accountId, JSON.stringify(creds));
      await this.attach(accountId, api, { fresh: true });
      state.status = 'connected';
      state.qr = null;
    }).catch(async err => {
      const msg = state.error || (err?.name === 'ZaloApiLoginQRAborted' ? 'Đã huỷ đăng nhập' : 'Đăng nhập Zalo thất bại: ' + (err?.message || err));
      state.status = state.status === 'connected' ? 'connected' : 'failed';
      state.error = msg;
      state.qr = null;
      if (!this.live.has(accountId)) {
        const { rows: hasData } = await pool.query('SELECT 1 FROM zalo_customers WHERE zalo_account_id = $1 LIMIT 1', [accountId]);
        if (isNew && !hasData.length) {
          await pool.query('DELETE FROM zalo_accounts WHERE id = $1 AND session_data IS NULL', [accountId]);
          this.emitAll('account_updated', { id: accountId });
        } else {
          await this.setStatus(accountId, 'disconnected', msg);
        }
      }
      console.error(`[Zalo] Đăng nhập QR ${accountId} lỗi:`, err?.message || err);
    });

    return { accountId };
  }

  getLoginState(accountId) {
    const s = this.logins.get(accountId);
    if (!s) return { status: this.live.has(accountId) ? 'connected' : 'idle' };
    return { status: s.status, qr: s.qr, scannedName: s.scannedName, error: s.error };
  }

  cancelLogin(accountId) {
    this.logins.get(accountId)?.abort?.();
  }

  async attach(accountId, api, { fresh = false } = {}) {
    const ownId = String(api.getOwnId());

    const { rows: dupRows } = await pool.query(
      'SELECT id, name FROM zalo_accounts WHERE zalo_uid = $1 AND id != $2',
      [ownId, accountId]
    );
    if (dupRows.length > 0) {
      try { api.listener.stop(); } catch { /* ignore */ }
      await pool.query('UPDATE zalo_accounts SET session_data = NULL WHERE id = $1', [accountId]);
      throw userError(`Tài khoản Zalo này đã được liên kết trong hệ thống (${dupRows[0].name}).`);
    }

    // Máy chủ web không giữ kết nối nghe Zalo: lưu hồ sơ rồi giao cho Worker nhận phiên
    if (this.isWebOnly()) {
      let prof = {};
      try { prof = (await api.fetchAccountInfo())?.profile || {}; } catch { /* ignore */ }
      await pool.query(`
        UPDATE zalo_accounts SET zalo_uid = $1,
          name = CASE WHEN $2 = 1 AND $3 != '' THEN $3 ELSE name END,
          phone = COALESCE(NULLIF($4, ''), phone), avatar = COALESCE(NULLIF($5, ''), avatar),
          updated_at = NOW()
        WHERE id = $6
      `, [ownId, fresh ? 1 : 0, prof.displayName || '', prof.phoneNumber || '', prof.avatar || '', accountId]);
      try { api.listener.stop(); } catch { /* ignore */ }
      await this.setStatus(accountId, 'connecting', 'Đang chuyển cho máy chủ nền kết nối...');
      pool.query(`NOTIFY zalo_account_attach, '${accountId}'`).catch(() => {});
      return;
    }

    // Nhận lock trước khi chạy listener
    const locked = await this.acquireLock(accountId);
    if (!locked) {
      console.warn(`[Zalo Lock] Tài khoản ${accountId} đang được instance khác giữ kết nối.`);
      try { api.listener.stop(); } catch {}
      return;
    }

    let profile = {};
    try { profile = (await api.fetchAccountInfo())?.profile || {}; } catch { /* ignore */ }

    await pool.query(`
      UPDATE zalo_accounts SET zalo_uid = $1,
        name = CASE WHEN $2 = 1 AND $3 != '' THEN $3 ELSE name END,
        phone = COALESCE(NULLIF($4, ''), phone), avatar = COALESCE(NULLIF($5, ''), avatar),
        updated_at = NOW()
      WHERE id = $6
    `, [ownId, fresh ? 1 : 0, profile.displayName || '', profile.phoneNumber || '', profile.avatar || '', accountId]);

    const heartbeatTimer = this.startHeartbeat(accountId);

    const entry = {
      api, ownId, reconnectTries: 0, heartbeatTimer,
      queue: new SendQueue({ perHour: CONFIG.ZALO_MAX_PER_HOUR, maxPending: 200 })
    };
    this.live.set(accountId, entry);

    const l = api.listener;
    l.on('message', m => { try { this.onMessage(accountId, m); } catch (e) { console.error('[Zalo] onMessage', e); } });
    l.on('undo', u => { try { this.onUndo(accountId, u); } catch (e) { console.error('[Zalo] onUndo', e); } });
    l.on('error', e => console.error(`[Zalo] ${accountId} listener error:`, e?.message || e));
    l.on('closed', (code, reason) => this.onClosed(accountId, code, reason));
    l.start({ retryOnClose: true });

    await this.setStatus(accountId, 'connected');
    const acc = await this.getSafeAccount(accountId);
    this.notify('success', 'Zalo đã kết nối', `${acc?.name || accountId} đang nhận tin nhắn thật.`, accountId);
    console.log(`✅ [Zalo] ${acc?.name || accountId} (${ownId}) đã kết nối (Instance: ${this.instanceId})`);
  }

  async onClosed(accountId, code, reason) {
    const entry = this.live.get(accountId);
    if (entry?.heartbeatTimer) clearInterval(entry.heartbeatTimer);
    this.live.delete(accountId);
    await this.releaseLock(accountId);

    const acc = await this.getSafeAccount(accountId);
    if (!acc) return;
    console.warn(`[Zalo] ${acc.name} mất kết nối (code ${code}) ${reason || ''}`);

    if (KICK_CODES.has(code)) {
      const msg = 'Tài khoản đang được mở trên Zalo Web/trình duyệt khác. Hãy đóng nơi đó rồi bấm "Kết nối lại".';
      await this.setStatus(accountId, 'kicked', msg);
      this.notify('warning', `Zalo ${acc.name} bị ngắt`, msg, accountId);
      return;
    }
    const tries = (entry?.reconnectTries || 0) + 1;
    if (tries > 3) {
      await this.setStatus(accountId, 'disconnected', 'Mất kết nối nhiều lần. Vui lòng kết nối lại bằng QR.');
      this.notify('error', `Zalo ${acc.name} mất kết nối`, 'Không thể tự kết nối lại.', accountId);
      return;
    }
    await this.setStatus(accountId, 'connecting', `Đang thử kết nối lại (lần ${tries})...`);
    setTimeout(() => this.restore(accountId, tries), 30_000 * tries).unref();
  }

  async restore(accountId, tries = 0) {
    if (this.isWebOnly()) {
      return false;
    }
    const raw = await this.loadSession(accountId);
    let creds = null;
    try { creds = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
    if (!creds?.cookie || !creds?.imei) {
      await this.setStatus(accountId, 'disconnected', null);
      return false;
    }

    // Kiểm tra xem có instance khác đang giữ lock không
    const canLock = await this.acquireLock(accountId);
    if (!canLock) {
      console.log(`[Zalo Restore] Bỏ qua ${accountId} vì instance khác đang giữ kết nối.`);
      return false;
    }

    try {
      const api = await this.newClient().login(creds);
      await this.attach(accountId, api);
      const e = this.live.get(accountId);
      if (e) e.reconnectTries = tries;
      return true;
    } catch (err) {
      await this.releaseLock(accountId);
      console.error(`[Zalo] Khôi phục phiên ${accountId} lỗi:`, err?.message || err);
      await this.setStatus(accountId, 'expired', 'Phiên đăng nhập đã hết hạn hoặc bị đăng xuất từ điện thoại. Vui lòng quét QR lại.');
      return false;
    }
  }

  async restoreAll() {
    this.startMediaSweep();
    if (this.isWebOnly()) {
      console.log('[Zalo] Chế độ Web Server (Cloud Run / ZALO_LISTENER=off): Bỏ qua khôi phục phiên Zalo trên web, Worker VPS sẽ duy trì kết nối.');
      return;
    }
    const { rows } = await pool.query(
      "SELECT id, session_data FROM zalo_accounts WHERE session_data IS NOT NULL AND status NOT IN ('kicked', 'expired')"
    );
    await pool.query("UPDATE zalo_accounts SET status = 'disconnected' WHERE session_data IS NULL AND status <> 'disconnected'");
    for (const { id } of rows) {
      if (this.live.has(id)) continue;
      await this.setStatus(id, 'connecting');
      await this.restore(id);
      await sleep(rand(2000, 5000));
    }
  }

  /** Worker gọi định kỳ: nhận lại các tài khoản có phiên nhưng chưa có ai giữ kết nối (vừa quét QR trên web, hoặc instance khác chết) */
  async adoptOrphans() {
    if (this.isWebOnly()) return;
    if (this.adopting) return;
    this.adopting = true;
    try {
      const { rows } = await pool.query(`
        SELECT id FROM zalo_accounts
        WHERE session_data IS NOT NULL AND status NOT IN ('kicked', 'expired')
          AND (locked_by IS NULL OR heartbeat_at < NOW() - INTERVAL '45 seconds')
      `);
      for (const { id } of rows) {
        if (this.live.has(id)) continue;
        await this.restore(id);
        await sleep(rand(2000, 5000));
      }
    } catch (e) {
      console.warn('[Zalo] adoptOrphans lỗi:', e.message);
    } finally {
      this.adopting = false;
    }
  }

  async saveSession(accountId, raw) {
    await pool.query('UPDATE zalo_accounts SET session_data = $1, updated_at = NOW() WHERE id = $2', [encryptData(raw), accountId]);
  }

  async loadSession(accountId) {
    const { rows } = await pool.query('SELECT session_data FROM zalo_accounts WHERE id = $1', [accountId]);
    if (!rows[0]?.session_data) return null;
    const { text, legacy } = decryptDataEx(rows[0].session_data);
    // Dữ liệu còn mã hoá bằng khoá cũ → mã hoá lại bằng khoá hiện tại
    if (text && legacy) this.saveSession(accountId, text).catch(() => {});
    return text;
  }

  async disconnectAccount(accountId) {
    this.cancelLogin(accountId);
    this.logins.delete(accountId);
    const entry = this.live.get(accountId);
    if (entry?.heartbeatTimer) clearInterval(entry.heartbeatTimer);
    this.live.delete(accountId);
    try { entry?.api.listener.removeAllListeners('closed'); entry?.api.listener.stop(); } catch { /* ignore */ }
    await this.releaseLock(accountId);
    await pool.query(`UPDATE zalo_accounts SET status = 'disconnected', session_data = NULL, last_error = NULL, updated_at = NOW() WHERE id = $1`, [accountId]);
    this.emitAll('account_updated', { id: accountId, status: 'disconnected' });
    return { success: true };
  }

  shutdown() {
    for (const [accountId, e] of this.live.entries()) {
      if (e.heartbeatTimer) clearInterval(e.heartbeatTimer);
      try { e.api.listener.removeAllListeners('closed'); e.api.listener.stop(); } catch { /* ignore */ }
      this.releaseLock(accountId).catch(() => {});
    }
  }

  /* --------------------------- Nhận tin từ Zalo --------------------------- */
  async ensureCustomer(accountId, uid, displayName, isGroup = false) {
    const { rows: custRows } = await pool.query(
      'SELECT * FROM zalo_customers WHERE zalo_account_id = $1 AND zalo_user_id = $2',
      [accountId, uid]
    );
    if (custRows.length > 0) {
      const c = custRows[0];
      const { rows: convRows } = await pool.query('SELECT * FROM zalo_conversations WHERE customer_id = $1', [c.id]);
      return { customer: c, conv: convRows[0] };
    }

    const id = 'cust-' + uuidv4().slice(0, 12);
    const convId = 'conv-' + uuidv4().slice(0, 12);
    await pool.query(`
      INSERT INTO zalo_customers (id, zalo_account_id, zalo_user_id, name, phone, avatar, notes, unread_count, last_message_at, created_at, updated_at, is_group)
      VALUES ($1, $2, $3, $4, '', '', '', 0, NOW(), NOW(), NOW(), $5)
      ON CONFLICT (id) DO NOTHING
    `, [id, accountId, uid, isGroup ? (displayName || 'Nhóm Zalo ' + uid.slice(-4)) : (displayName || 'Khách Zalo ' + uid.slice(-4)), !!isGroup]);

    await pool.query(`
      INSERT INTO zalo_conversations (id, customer_id, zalo_account_id, is_replied, last_message, last_message_time, pinned, created_at, updated_at)
      VALUES ($1, $2, $3, 1, '', NOW(), 0, NOW(), NOW())
      ON CONFLICT (id) DO NOTHING
    `, [convId, id, accountId]);

    (isGroup ? this.refreshGroupProfile(accountId, id, uid) : this.refreshProfile(accountId, id, uid)).catch(() => {});

    const { rows: newCust } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [id]);
    const { rows: newConv } = await pool.query('SELECT * FROM zalo_conversations WHERE id = $1', [convId]);
    return {
      customer: newCust[0],
      conv: newConv[0]
    };
  }

  async refreshProfile(accountId, customerId, uid) {
    const e = this.live.get(accountId);
    if (!e) return;
    try {
      const r = await e.api.getUserInfo(uid);
      const p = r?.changed_profiles?.[uid] || r?.changed_profiles?.[`${uid}_0`] || Object.values(r?.changed_profiles || {})[0];
      if (!p) return;
      await pool.query(`
        UPDATE zalo_customers SET name = COALESCE(NULLIF($1, ''), name), avatar = COALESCE(NULLIF($2, ''), avatar),
          phone = CASE WHEN phone IS NULL OR phone = '' THEN COALESCE($3, '') ELSE phone END,
          updated_at = NOW()
        WHERE id = $4
      `, [p.displayName || p.zaloName || '', p.avatar || '', p.phoneNumber || '', customerId]);
      this.emitForCustomer(customerId, 'conversation_updated', {});
    } catch { /* thông tin hồ sơ là phụ, bỏ qua lỗi */ }
  }

  /** Tên, ảnh đại diện và số thành viên của nhóm Zalo */
  async refreshGroupProfile(accountId, customerId, groupId) {
    const e = this.live.get(accountId);
    if (!e) return;
    try {
      const r = await e.api.getGroupInfo(groupId);
      const g = r?.gridInfoMap?.[groupId] || Object.values(r?.gridInfoMap || {})[0];
      if (!g) return;
      await pool.query(`
        UPDATE zalo_customers SET name = COALESCE(NULLIF($1, ''), name), avatar = COALESCE(NULLIF($2, ''), avatar),
          member_count = COALESCE($3, member_count), updated_at = NOW()
        WHERE id = $4
      `, [g.name || '', g.avt || g.fullAvt || '', Number.isFinite(Number(g.totalMember)) ? Number(g.totalMember) : null, customerId]);
      this.emitForCustomer(customerId, 'conversation_updated', {});
    } catch { /* thông tin nhóm là phụ */ }
  }

  describeContent(content, msgType = '') {
    if (typeof content === 'string') {
      const trimmed = content.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          content = JSON.parse(trimmed);
        } catch { /* keep as string */ }
      }
    }
    if (typeof content === 'string') return { text: content, type: 'text', url: null, name: null, size: null };
    if (content && typeof content === 'object') {
      const c = content;
      const label = c.title || c.description || c.params?.fileName || c.fileName || '';
      const href = typeof c.href === 'string' ? c.href : (c.url || c.link || c.hdUrl || c.normalUrl || c.params?.fileUrl || c.thumb || '');
      const thumb = typeof c.thumb === 'string' ? c.thumb : '';
      const finalUrl = href || thumb || null;

      const isVideo = msgType?.includes('video') || c.type === 'video' || /\.(mp4|webm|mov|m4v|avi|mkv)(\?.*)?$/i.test(finalUrl || label);
      const isAudio = !isVideo && (msgType?.includes('voice') || msgType?.includes('audio') || c.type === 'voice' || c.type === 'audio' || /\.(mp3|wav|ogg|m4a|aac)(\?.*)?$/i.test(finalUrl || label));
      const isImg = !isVideo && !isAudio && (msgType?.includes('photo') || c.type === 'photo' || /\.(jpg|jpeg|png|webp|gif|bmp)(\?.*)?$/i.test(finalUrl || label));
      const isFile = !isVideo && !isAudio && !isImg && (msgType?.includes('file') || c.type === 'file' || !!c.params?.fileId || !!finalUrl);

      let finalType = 'text';
      if (isVideo) finalType = 'video';
      else if (isAudio) finalType = 'audio';
      else if (isImg) finalType = 'image';
      else if (isFile) finalType = 'file';

      const defaultName = isVideo ? 'Video.mp4' : (isAudio ? 'Ghi-am.mp3' : (isImg ? 'Hinh-anh.jpg' : 'Tai-lieu'));
      const text = label || (isVideo ? '[Video]' : (isAudio ? '[Tin nhắn thoại]' : (isImg ? '[Hình ảnh]' : '[Tệp tin]')));

      return {
        text: text.trim(),
        type: finalType,
        url: finalUrl,
        name: label || defaultName,
        size: c.params?.fileSize || c.fileSize || null
      };
    }
    return { text: '[Tin nhắn không hỗ trợ]', type: 'attachment', url: null, name: null, size: null };
  }

  /**
   * Tự động tải media/tập tin từ CDN của Zalo về kho lưu trữ hệ thống (không cần nhân viên bấm).
   * Tự thử lại tối đa 3 lần (link Zalo đôi khi trả lỗi tạm thời) và có quét bù định kỳ (sweepUnarchivedMedia).
   */
  async archiveMediaLocally(messageId, remoteUrl, originalName, attempt = 1) {
    if (!remoteUrl || typeof remoteUrl !== 'string' || !/^https?:\/\//i.test(remoteUrl)) {
      return null;
    }
    this.archiving = this.archiving || new Set();
    if (this.archiving.has(messageId)) return null;
    this.archiving.add(messageId);
    const MAX_BYTES = 80 * 1024 * 1024;
    try {
      const res = await fetch(remoteUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
        signal: AbortSignal.timeout(60000)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > MAX_BYTES) throw Object.assign(new Error('Tệp quá lớn để lưu tự động'), { permanent: true });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) throw Object.assign(new Error('Tệp quá lớn để lưu tự động'), { permanent: true });

      const mime = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
      if (/text\/html/i.test(mime)) throw Object.assign(new Error('Liên kết trả về trang web, không phải tệp'), { permanent: true });
      const MIME_EXT = {
        'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic',
        'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
        'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
        'application/pdf': '.pdf'
      };
      let ext = path.extname(originalName || '').toLowerCase();
      if (!ext || ext.length > 5) {
        ext = path.extname(remoteUrl.split('?')[0]).toLowerCase();
        if (!ext || ext.length > 5) ext = MIME_EXT[mime] || '.bin';
      }
      const base = path.basename(originalName || 'zalo_media', path.extname(originalName || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `${Date.now()}_${base.slice(0, 30) || 'zalo_media'}${ext}`;

      // Lưu trữ lên Google Cloud Storage (GCS)
      const uploadRes = await googleDriveService.uploadFile({
        buffer: buf,
        originalname: filename,
        mimetype: mime,
        subfolder: 'zalo/media'
      });

      const permanentUrl = uploadRes?.url || `/uploads/zalo/media/${filename}`;

      await pool.query(`
        UPDATE zalo_messages
        SET attachment_url = $1, attachment_size = COALESCE(NULLIF(attachment_size, 0), $2), is_synced = 1,
            attachment_name = COALESCE(NULLIF(attachment_name, ''), $4)
        WHERE id = $3
      `, [permanentUrl, buf.length, messageId, filename]);

      const { rows: updatedRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
      if (updatedRows.length > 0) {
        const updatedMsg = updatedRows[0];
        const { rows: convRows } = await pool.query('SELECT customer_id FROM zalo_conversations WHERE id = $1', [updatedMsg.conversation_id]);
        if (convRows.length > 0) {
          this.emitForCustomer(convRows[0].customer_id, 'message_updated', { message: updatedMsg });
          this.emitForCustomer(convRows[0].customer_id, 'conversation_updated', { conversationId: updatedMsg.conversation_id });
        }
      }
      return permanentUrl;
    } catch (err) {
      console.warn(`[Zalo Media Archive] Lần ${attempt} không tải được ${remoteUrl}:`, err.message);
      if (!err.permanent && attempt < 3) {
        setTimeout(() => this.archiveMediaLocally(messageId, remoteUrl, originalName, attempt + 1).catch(() => {}), 20_000 * attempt).unref();
      } else {
        this.archiveFails = this.archiveFails || new Map();
        this.archiveFails.set(messageId, (this.archiveFails.get(messageId) || 0) + 1);
      }
      return null;
    } finally {
      this.archiving.delete(messageId);
    }
  }

  /** Quét bù: tự lưu những media đến trong 7 ngày gần đây mà chưa lưu được (mất mạng, restart giữa chừng...) */
  async sweepUnarchivedMedia() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const { rows } = await pool.query(`
        SELECT id, attachment_url, attachment_name FROM zalo_messages
        WHERE COALESCE(is_synced, 0) = 0 AND COALESCE(is_recalled, 0) = 0
          AND attachment_url ~* '^https?://' AND attachment_url NOT LIKE 'https://storage.googleapis.com/%'
          AND created_at > NOW() - INTERVAL '7 days'
        ORDER BY created_at DESC LIMIT 15
      `);
      for (const r of rows) {
        if ((this.archiveFails?.get(r.id) || 0) >= 4) continue;
        await this.archiveMediaLocally(r.id, r.attachment_url, r.attachment_name);
      }
    } catch (e) {
      console.warn('[Zalo Media Sweep]', e.message);
    } finally {
      this.sweeping = false;
    }
  }

  startMediaSweep() {
    if (this.mediaSweepTimer) return;
    this.mediaSweepTimer = setInterval(() => this.sweepUnarchivedMedia(), 60_000);
    this.mediaSweepTimer.unref();
  }

  async onMessage(accountId, m) {
    const isGroup = m.type === ThreadType.Group;
    if (m.type !== ThreadType.User && !isGroup) return;
    const uid = String(m.threadId);
    const zMsgId = String(m.data.msgId || '');
    const cliId = String(m.data.cliMsgId || '');

    if (zMsgId) {
      const { rows: existRows } = await pool.query(
        'SELECT 1 FROM zalo_messages WHERE zalo_account_id = $1 AND zalo_msg_id = $2',
        [accountId, zMsgId]
      );
      if (existRows.length > 0) return;
    }

    const { text, type, url: attachUrl, name: attachName, size: attachSize } = this.describeContent(m.data.content, m.data.msgType);

    // Giờ thật của tin nhắn theo Zalo (ms). Tin được Zalo gửi bù sau khi worker khởi động lại/deploy
    // sẽ giữ đúng giờ gốc thay vì bị đóng dấu giờ nhận. Giá trị bất thường hoặc vượt tương lai → dùng giờ hiện tại.
    const zTs = Number(m.data.ts);
    const nowMs = Date.now();
    const msgAt = (Number.isFinite(zTs) && zTs > nowMs - 7 * 86400_000 && zTs <= nowMs + 10_000)
      ? new Date(zTs) : new Date(nowMs);

    const { customer, conv } = await this.ensureCustomer(accountId, uid, isGroup ? '' : (m.isSelf ? '' : m.data.dName), isGroup);

    if (m.isSelf) {
      // 1. Kiểm tra cache echoes trong bộ nhớ
      const key = `${accountId}:${uid}:${text}`;
      let pendingId = this.echoes.get(key);
      if (!pendingId) {
        // Thử tìm theo prefix tài khoản + đối tác (ví dụ gửi ảnh/media, text được biến đổi)
        for (const [k, v] of this.echoes.entries()) {
          if (k.startsWith(`${accountId}:${uid}:`)) {
            pendingId = v;
            this.echoes.delete(k);
            break;
          }
        }
      }

      // 2. Nếu vẫn chưa có trong RAM, kiểm tra trong DB xem có tin nhắn nhân viên vừa gửi trong vòng 2 phút qua chưa có zalo_msg_id (hoặc khớp zalo_msg_id) không
      if (!pendingId && conv) {
        const { rows: pendingStaffRows } = await pool.query(`
          SELECT id FROM zalo_messages
          WHERE conversation_id = $1 AND sender_type = 'staff'
            AND (zalo_msg_id IS NULL OR zalo_msg_id = $2)
            AND created_at > NOW() - INTERVAL '2 minutes'
          ORDER BY created_at DESC LIMIT 1
        `, [conv.id, zMsgId]);

        if (pendingStaffRows.length > 0) {
          pendingId = pendingStaffRows[0].id;
        }
      }

      if (pendingId) {
        if (key) this.echoes.delete(key);
        await pool.query(
          'UPDATE zalo_messages SET zalo_msg_id = COALESCE($1, zalo_msg_id), zalo_cli_msg_id = COALESCE($2, zalo_cli_msg_id), created_at = COALESCE(created_at, $4) WHERE id = $3',
          [zMsgId, cliId, pendingId, msgAt]
        );
        // Cập nhật lại tin nhắn cho client (để UI cập nhật zalo_msg_id nếu cần)
        const { rows: updatedRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [pendingId]);
        if (updatedRows.length) {
          this.emitForCustomer(customer.id, 'message_updated', { message: updatedRows[0] });
        }
        return;
      }
    }
    const memberName = isGroup && !m.isSelf ? (String(m.data.dName || '').trim() || 'Thành viên') : null;
    const msgId = 'msg-' + uuidv4();
    const isCloud = attachUrl && (attachUrl.startsWith('https://storage.googleapis.com/') || attachUrl.startsWith('/uploads/'));

    await pool.query(`
      INSERT INTO zalo_messages (
        id, conversation_id, zalo_account_id, sender_type, sender_id, sender_name,
        content, message_type, attachment_url, attachment_name, attachment_size,
        is_synced, zalo_msg_id, zalo_cli_msg_id, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    `, [
      msgId, conv.id, accountId,
      m.isSelf ? 'staff' : 'customer',
      m.isSelf ? 'zalo-phone' : (isGroup ? String(m.data.uidFrom || customer.id) : customer.id),
      m.isSelf ? 'Gửi từ điện thoại' : (memberName || customer.name),
      text, type, attachUrl, attachName, attachSize, isCloud ? 1 : 0, zMsgId, cliId, msgAt
    ]);

    if (m.isSelf) {
      await pool.query(`UPDATE zalo_conversations SET last_message = $1, last_message_time = $3, is_replied = 1, updated_at = NOW() WHERE id = $2 AND ($3::timestamptz >= last_message_time OR last_message_time IS NULL)`, [text, conv.id, msgAt]);
      await pool.query(`UPDATE zalo_customers SET unread_count = 0, last_message_at = GREATEST(last_message_at, $2::timestamptz), updated_at = NOW() WHERE id = $1`, [customer.id, msgAt]);
    } else {
      await pool.query(`UPDATE zalo_conversations SET last_message = $1, last_message_time = $3, is_replied = 0, updated_at = NOW() WHERE id = $2 AND ($3::timestamptz >= last_message_time OR last_message_time IS NULL)`, [memberName ? `${memberName}: ${text}` : text, conv.id, msgAt]);
      await pool.query(`UPDATE zalo_customers SET unread_count = unread_count + 1, last_message_at = GREATEST(last_message_at, $2::timestamptz), updated_at = NOW() WHERE id = $1`, [customer.id, msgAt]);
    }

    // Tự động tải về và đồng bộ vĩnh viễn media/tập tin vào GCS
    if (attachUrl && /^https?:\/\//i.test(attachUrl)) {
      this.archiveMediaLocally(msgId, attachUrl, attachName).catch(() => {});
    }

    const { rows: messageRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [msgId]);
    const message = messageRows[0];
    this.emitForCustomer(customer.id, 'new_message', { conversationId: conv.id, customerId: customer.id, message });
    this.emitForCustomer(customer.id, 'conversation_updated', { conversationId: conv.id });
  }

  async onUndo(accountId, u) {
    const gid = String(u.data?.content?.globalMsgId ?? '');
    const cid = String(u.data?.content?.cliMsgId ?? '');
    const { rows } = await pool.query(`
      SELECT * FROM zalo_messages WHERE zalo_account_id = $1 AND ((zalo_msg_id = $2 AND $2 != '') OR (zalo_cli_msg_id = $3 AND $3 != ''))
    `, [accountId, gid, cid]);
    if (rows.length > 0) await this.recallMessage(rows[0].id);
  }

  async recallMessage(messageId) {
    const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
    if (!msgRows.length) throw userError('Tin nhắn không tồn tại');
    const msg = msgRows[0];

    await pool.query(`UPDATE zalo_messages SET is_recalled = 1, recalled_at = NOW() WHERE id = $1`, [messageId]);
    const { rows: updatedRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
    const updated = updatedRows[0];

    const { rows: convRows } = await pool.query('SELECT customer_id, zalo_account_id FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
    if (convRows.length > 0) {
      const conv = convRows[0];
      this.emitForCustomer(conv.customer_id, 'message_recalled', {
        messageId, conversationId: msg.conversation_id, recalledAt: updated.recalled_at, originalContent: msg.content
      });

      // Gọi API thu hồi trực tiếp trên máy chủ Zalo nếu phiên đang kết nối và có zalo_msg_id
      const entry = this.live.get(conv.zalo_account_id);
      if (entry && msg.zalo_msg_id) {
        try {
          const { rows: custRows } = await pool.query('SELECT zalo_user_id, is_group FROM zalo_customers WHERE id = $1', [conv.customer_id]);
          if (custRows.length > 0) {
            const c = custRows[0];
            await entry.api.undo({
              msgId: String(msg.zalo_msg_id),
              cliMsgId: String(msg.zalo_cli_msg_id || '0')
            }, c.zalo_user_id, c.is_group ? ThreadType.Group : ThreadType.User);
          }
        } catch (undoErr) {
          console.warn('[Zalo Recall Undo API]', undoErr?.message || undoErr);
        }
      }
    }
    return updated;
  }

  /* ------------------- Thả biểu cảm / Reactions tin nhắn ------------------ */
  async toggleReaction(messageId, emoji, staffName = 'Nhân viên') {
    const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
    if (!msgRows.length) throw userError('Tin nhắn không tồn tại');
    const msg = msgRows[0];

    let reactions = msg.reactions || {};
    if (typeof reactions === 'string') {
      try { reactions = JSON.parse(reactions); } catch (e) { reactions = {}; }
    }
    let userList = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
    const idx = userList.indexOf(staffName);
    if (idx !== -1) {
      userList.splice(idx, 1);
      if (userList.length === 0) delete reactions[emoji];
      else reactions[emoji] = userList;
    } else {
      userList.push(staffName);
      reactions[emoji] = userList;
    }

    await pool.query('UPDATE zalo_messages SET reactions = $1 WHERE id = $2', [JSON.stringify(reactions), messageId]);

    // Đồng bộ biểu cảm sang Zalo thật nếu phiên đang kết nối
    const entry = this.live.get(msg.zalo_account_id);
    if (entry && msg.zalo_msg_id) {
      try {
        const emojiMap = {
          '👍': Reactions.LIKE,
          '❤️': Reactions.HEART,
          '😆': Reactions.HAHA,
          '😮': Reactions.WOW,
          '😢': Reactions.CRY,
          '😡': Reactions.ANGRY
        };
        const zaloReaction = emojiMap[emoji];
        if (zaloReaction) {
          const { rows: custRows } = await pool.query('SELECT zalo_user_id, is_group FROM zalo_customers WHERE id = (SELECT customer_id FROM zalo_conversations WHERE id = $1)', [msg.conversation_id]);
          if (custRows.length > 0) {
            const c = custRows[0];
            await entry.api.addReaction(zaloReaction, {
              data: {
                msgId: String(msg.zalo_msg_id),
                cliMsgId: String(msg.zalo_cli_msg_id || '0')
              },
              threadId: c.zalo_user_id,
              type: c.is_group ? ThreadType.Group : ThreadType.User
            });
          }
        }
      } catch (rErr) {
        console.warn('[Zalo addReaction]', rErr?.message || rErr);
      }
    }

    const { rows: convRows } = await pool.query('SELECT customer_id FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
    if (convRows.length > 0) {
      this.emitForCustomer(convRows[0].customer_id, 'message_reactions_updated', {
        messageId, conversationId: msg.conversation_id, reactions
      });
    }

    return { success: true, reactions };
  }

  /* ------------------- Lấy thành viên nhóm Zalo ------------------ */
  async getGroupMembers(accountId, groupId) {
    const entry = this.live.get(accountId);
    if (!entry) return [];
    try {
      const info = await entry.api.getGroupInfo(groupId);
      const g = info?.gridInfoMap?.[groupId] || Object.values(info?.gridInfoMap || {})[0];
      const uids = g?.memVerList || [];
      if (!uids.length) return [];
      const subUids = uids.slice(0, 60);
      const memRes = await entry.api.getGroupMembersInfo(subUids);
      const profiles = memRes?.profiles || {};
      return Object.entries(profiles).map(([uid, p]) => ({
        id: uid,
        name: p.displayName || p.zaloName || 'Thành viên',
        avatar: p.avatar || ''
      }));
    } catch (err) {
      console.warn('[Zalo getGroupMembers]', err?.message || err);
      return [];
    }
  }

  /* ------------------------------ Gửi tin ------------------------------- */
  async sendMessage({ conversationId, senderStaff, content, messageType = 'text', priority = 'manual', attachments = [], attachmentUrl = null, attachmentName = null, attachmentSize = null, existingMessageId = null, replyToId = null }) {
    const { rows: convRows } = await pool.query('SELECT * FROM zalo_conversations WHERE id = $1', [conversationId]);
    if (!convRows.length) throw userError('Hội thoại không tồn tại');
    const conv = convRows[0];

    const { rows: custRows } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [conv.customer_id]);
    const customer = custRows[0];

    // Lấy thông tin tin nhắn được trả lời (quote) nếu có
    let replyMsg = null;
    let effectiveReplyToId = replyToId;
    if (!effectiveReplyToId && existingMessageId) {
      const { rows: emRows } = await pool.query('SELECT reply_to_id FROM zalo_messages WHERE id = $1', [existingMessageId]);
      if (emRows.length > 0 && emRows[0].reply_to_id) {
        effectiveReplyToId = emRows[0].reply_to_id;
      }
    }
    if (effectiveReplyToId) {
      const { rows: rRows } = await pool.query(
        'SELECT id, sender_name, content, message_type, zalo_msg_id, zalo_cli_msg_id, created_at, attachment_name FROM zalo_messages WHERE id = $1',
        [effectiveReplyToId]
      );
      if (rRows.length > 0) replyMsg = rRows[0];
    }
    const replySender = replyMsg?.sender_name || null;
    const replyContent = (replyMsg?.content || (replyMsg?.attachment_name ? `[Tập tin] ${replyMsg.attachment_name}` : '')) || null;

    const entry = this.live.get(conv.zalo_account_id);
    if (!entry) {
      // 1. Chống vòng lặp vô tận: Nếu đang chạy trong Worker hoặc tin này đã từ outbox sang (existingMessageId) -> KHÔNG BAO GIỜ đẩy lại vào outbox
      if (this.isWorkerMode || existingMessageId || process.env.IS_ZALO_WORKER === 'true') {
        throw new ZaloNotConnectedError();
      }

      // 2. Kiểm tra xem tài khoản có đang được kết nối bởi VPS Worker không
      const { rows: accRows } = await pool.query('SELECT status, locked_by, locked_at FROM zalo_accounts WHERE id = $1', [conv.zalo_account_id]);
      const isWorkerActive = accRows.length && (
        accRows[0].status === 'connected' ||
        (accRows[0].locked_by && accRows[0].locked_at && new Date(accRows[0].locked_at) > new Date(Date.now() - 3 * 60_000))
      );
      if (isWorkerActive) {
        const outboxId = 'out-' + uuidv4();
        const effectiveContent = (content || (attachmentName ? `[Tập tin] ${attachmentName}` : '')).trim();
        const msgId = 'msg-' + uuidv4();

        // 1. Lưu bản ghi tin nhắn tạm vào PostgreSQL để UI hiển thị ngay lập tức
        await pool.query(`
          INSERT INTO zalo_messages (
            id, conversation_id, zalo_account_id, sender_type, sender_id, sender_name,
            content, message_type, attachment_url, attachment_name, attachment_size, is_synced,
            reply_to_id, reply_to_sender, reply_to_content, created_at
          ) VALUES ($1, $2, $3, 'staff', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
        `, [
          msgId, conv.id, conv.zalo_account_id,
          senderStaff?.id || 'system',
          senderStaff?.name || 'Hệ thống',
          effectiveContent,
          messageType,
          attachmentUrl,
          attachmentName,
          attachmentSize,
          attachmentUrl ? 1 : 0,
          replyMsg?.id || null,
          replySender,
          replyContent
        ]);

        // 2. Lưu vào hàng đợi Outbox để VPS Worker gửi thật
        await pool.query(`
          INSERT INTO zalo_outbox (
            id, account_id, conversation_id, sender_staff_id, sender_staff_name,
            content, message_type, attachment_url, attachment_name, attachment_size, status, created_at, message_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', NOW(), $11)
        `, [
          outboxId, conv.zalo_account_id, conv.id,
          Number.isInteger(Number(senderStaff?.id)) ? Number(senderStaff.id) : null,
          senderStaff?.name || 'Hệ thống',
          effectiveContent,
          messageType,
          attachmentUrl,
          attachmentName,
          attachmentSize,
          msgId
        ]);

        // 3. Thông báo cho VPS Worker qua PostgreSQL NOTIFY
        pool.query(`NOTIFY zalo_outbox_queue, '${outboxId}'`).catch(() => {});

        // 4. Cập nhật hội thoại
        await pool.query(`
          UPDATE zalo_conversations
          SET last_message = $1, last_message_time = NOW(), is_replied = 1, updated_at = NOW()
          WHERE id = $2
        `, [effectiveContent.slice(0, 100), conv.id]);

        return {
          id: msgId,
          conversation_id: conv.id,
          content: effectiveContent,
          message_type: messageType,
          attachment_url: attachmentUrl,
          attachment_name: attachmentName,
          sender_type: 'staff',
          reply_to_id: replyMsg?.id || null,
          reply_to_sender: replySender,
          reply_to_content: replyContent,
          created_at: new Date().toISOString()
        };
      }

      throw new ZaloNotConnectedError();
    }
    if (!customer?.zalo_user_id) throw userError('Khách hàng chưa có mã Zalo.');

    const gap = priority === 'auto'
      ? [CONFIG.ZALO_AUTO_GAP_MIN_MS, CONFIG.ZALO_AUTO_GAP_MAX_MS]
      : [CONFIG.ZALO_MANUAL_GAP_MIN_MS, CONFIG.ZALO_MANUAL_GAP_MAX_MS];

    const msgId = existingMessageId || ('msg-' + uuidv4());
    const effectiveContent = (content || (attachmentName ? `[Tập tin] ${attachmentName}` : '')).trim();
    const echoKey = `${conv.zalo_account_id}:${customer.zalo_user_id}:${effectiveContent}`;

    // Xử lý đính kèm thật nếu có attachmentUrl nhưng chưa có file cục bộ
    let tempFilePath = null;
    let effectiveAttachments = Array.isArray(attachments) ? [...attachments] : [];

    if (effectiveAttachments.length === 0 && attachmentUrl) {
      try {
        if (/^https?:\/\//i.test(attachmentUrl)) {
          // Tải từ URL về temp file
          const cleanExt = path.extname(attachmentName || '') || path.extname(attachmentUrl.split('?')[0]) || (messageType === 'image' ? '.jpg' : '.pdf');
          tempFilePath = path.join(os.tmpdir(), `zalo_send_${Date.now()}_${uuidv4().slice(0, 6)}${cleanExt}`);
          const fetchRes = await fetch(attachmentUrl, { signal: AbortSignal.timeout(30000) });
          const ctype = (fetchRes.headers.get('content-type') || '').toLowerCase();
          // Trang web (ví dụ trang xem của Google Drive) không phải tệp thật → chỉ gửi nội dung kèm link
          if (fetchRes.ok && !ctype.includes('text/html')) {
            const buf = Buffer.from(await fetchRes.arrayBuffer());
            await fs.promises.writeFile(tempFilePath, buf);
            effectiveAttachments.push(tempFilePath);
          }
        } else if (attachmentUrl.startsWith('/uploads/')) {
          const localPath = path.resolve(__dirname, '../../public', attachmentUrl.replace(/^\//, ''));
          if (fs.existsSync(localPath)) {
            effectiveAttachments.push(localPath);
          }
        }
      } catch (attErr) {
        console.warn('[Zalo Send] Không thể chuẩn bị tệp đính kèm gửi thật:', attErr.message);
      }
    }

    try {
      const result = await entry.queue.push(async () => {
        if (!this.live.has(conv.zalo_account_id)) throw new ZaloNotConnectedError();
        this.echoes.set(echoKey, msgId);
        if (messageType === 'image') {
          this.echoes.set(`${conv.zalo_account_id}:${customer.zalo_user_id}:[Hình ảnh]`, msgId);
        } else if (messageType === 'file') {
          this.echoes.set(`${conv.zalo_account_id}:${customer.zalo_user_id}:[Tệp tin]`, msgId);
          if (attachmentName) {
            this.echoes.set(`${conv.zalo_account_id}:${customer.zalo_user_id}:${attachmentName}`, msgId);
          }
        }
        setTimeout(() => {
          this.echoes.delete(echoKey);
          this.echoes.delete(`${conv.zalo_account_id}:${customer.zalo_user_id}:[Hình ảnh]`);
          this.echoes.delete(`${conv.zalo_account_id}:${customer.zalo_user_id}:[Tệp tin]`);
          if (attachmentName) this.echoes.delete(`${conv.zalo_account_id}:${customer.zalo_user_id}:${attachmentName}`);
        }, 60_000).unref();

        // Tin do Cloud Run đã lưu sẵn (qua outbox) thì không lưu lần nữa → tránh hiện tin trùng
        if (!existingMessageId) await pool.query(`
          INSERT INTO zalo_messages (
            id, conversation_id, zalo_account_id, sender_type, sender_id, sender_name,
            content, message_type, attachment_url, attachment_name, attachment_size, is_synced,
            reply_to_id, reply_to_sender, reply_to_content, created_at
          ) VALUES ($1, $2, $3, 'staff', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
        `, [
          msgId, conv.id, conv.zalo_account_id,
          senderStaff?.id || 'system',
          senderStaff?.name || 'Hệ thống',
          effectiveContent,
          messageType,
          attachmentUrl,
          attachmentName,
          attachmentSize,
          attachmentUrl ? 1 : 0,
          replyMsg?.id || null,
          replySender,
          replyContent
        ]);

        try {
          const payload = { msg: content || '' };
          if (effectiveAttachments.length > 0) {
            payload.attachments = effectiveAttachments;
          }
          if (replyMsg && replyMsg.zalo_msg_id) {
            payload.quote = {
              msgId: Number(replyMsg.zalo_msg_id),
              cliMsgId: Number(replyMsg.zalo_cli_msg_id || 0),
              content: replyMsg.content || '',
              msgType: 1,
              uidFrom: customer.zalo_user_id,
              ts: new Date(replyMsg.created_at).getTime(),
              propertyExt: {},
              ttl: 0
            };
          }
          try {
            return await entry.api.sendMessage(payload, customer.zalo_user_id, customer.is_group ? ThreadType.Group : ThreadType.User);
          } catch (sendErr) {
            if (payload.quote) {
              console.warn('[Zalo Send] Lỗi kèm quote, thử lại không quote:', sendErr?.message);
              delete payload.quote;
              return await entry.api.sendMessage(payload, customer.zalo_user_id, customer.is_group ? ThreadType.Group : ThreadType.User);
            }
            throw sendErr;
          }
        } catch (err) {
          await pool.query('DELETE FROM zalo_messages WHERE id = $1', [msgId]);
          this.echoes.delete(echoKey);
          this.echoes.delete(`${conv.zalo_account_id}:${customer.zalo_user_id}:[Hình ảnh]`);
          this.echoes.delete(`${conv.zalo_account_id}:${customer.zalo_user_id}:[Tệp tin]`);
          if (attachmentName) this.echoes.delete(`${conv.zalo_account_id}:${customer.zalo_user_id}:${attachmentName}`);
          throw userError('Zalo từ chối gửi tin: ' + (err?.message || 'lỗi không xác định'));
        }
      }, gap);

      const zId = result?.message?.msgId;
      if (zId) {
        await pool.query(
          'UPDATE zalo_messages SET zalo_msg_id = COALESCE(zalo_msg_id, $1) WHERE id = $2',
          [String(zId), msgId]
        );
      }

      await pool.query(
        `UPDATE zalo_conversations SET last_message = $1, last_message_time = NOW(), is_replied = 1, updated_at = NOW() WHERE id = $2`,
        [effectiveContent, conv.id]
      );
      await pool.query(
        `UPDATE zalo_customers SET unread_count = 0, last_message_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [conv.customer_id]
      );

      const { rows: msgRes } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [msgId]);
      const message = msgRes[0];

      this.emitForCustomer(conv.customer_id, 'new_message', { conversationId: conv.id, customerId: conv.customer_id, message });
      this.emitForCustomer(conv.customer_id, 'conversation_updated', { conversationId: conv.id });
      return message;
    } finally {
      if (tempFilePath) {
        fs.promises.unlink(tempFilePath).catch(() => {});
      }
    }
  }
}

function userError(message) {
  const e = new Error(message);
  e.expose = true;
  return e;
}

class ZaloNotConnectedError extends Error {
  constructor() {
    super('Tài khoản Zalo của khách này đang không kết nối. Vào mục "Tài khoản Zalo" để kết nối lại.');
    this.name = 'ZaloNotConnectedError';
    this.expose = true;
  }
}

const zaloService = new ZaloService();

module.exports = {
  zaloService,
  userError,
  ZaloNotConnectedError
};
