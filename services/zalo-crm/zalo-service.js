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
    this.manualSentTimes = [];
    this.autoSentTimes = [];
    this.pending = 0;
  }

  /** gap: [min,max] ms giãn cách so với tin trước */
  push(fn, gap, { priority = 'manual' } = {}) {
    if (this.pending >= this.limits.maxPending) {
      return Promise.reject(userError('Hàng đợi gửi tin đang quá tải, vui lòng thử lại sau ít phút.'));
    }
    this.pending++;
    const job = this.chain.then(async () => {
      const hourAgo = Date.now() - 3600_000;
      const isAuto = priority === 'auto';
      if (isAuto) {
        this.autoSentTimes = this.autoSentTimes.filter(t => t > hourAgo);
        const maxAuto = this.limits.perHour || 60;
        if (this.autoSentTimes.length >= maxAuto) {
          throw userError(`Tài khoản Zalo đã gửi ${maxAuto} tin tự động trong 1 giờ qua. Tạm dừng để tránh bị Zalo khoá.`);
        }
      } else {
        this.manualSentTimes = this.manualSentTimes.filter(t => t > hourAgo);
        const maxManual = this.limits.manualPerHour || CONFIG.ZALO_MANUAL_MAX_PER_HOUR || 600;
        if (this.manualSentTimes.length >= maxManual) {
          throw userError(`Tài khoản Zalo đã gửi ${maxManual} tin trong 1 giờ qua. Tạm dừng ít phút để bảo vệ tài khoản.`);
        }
      }
      const wait = this.lastSentAt + rand(gap[0], gap[1]) - Date.now();
      if (wait > 0) await sleep(wait);
      let timer;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Quá thời gian chờ phản hồi từ máy chủ Zalo (40s)')), 40_000);
          if (timer.unref) timer.unref();
        });
        const res = await Promise.race([fn(), timeoutPromise]);
        this.lastSentAt = Date.now();
        if (isAuto) {
          this.autoSentTimes.push(this.lastSentAt);
        } else {
          this.manualSentTimes.push(this.lastSentAt);
        }
        return res;
      } finally {
        clearTimeout(timer);
      }
    });
    this.chain = job.catch(() => {}).finally(() => { this.pending--; });
    return job;
  }
}

function fixMojibakeFilename(name) {
  if (!name || typeof name !== 'string') return name;
  if (/[ÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ]/.test(name)) {
    try {
      const decoded = Buffer.from(name, 'latin1').toString('utf8');
      if (!decoded.includes('\uFFFD')) return decoded;
    } catch { /* ignore */ }
  }
  return name;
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
    /** Tập các accountId đang trong tiến trình restore để chống đua lệnh */
    this.restoringSet = new Set();
    /** ID duy nhất của instance Node.js này để khoá kết nối phân tán trên Cloud Run */
    this.instanceId = `${process.pid}_${os.hostname()}_${crypto.randomBytes(4).toString('hex')}`;
    this.isWorkerMode = false;
  }

  isWebOnly() {
    if (this.isWorkerMode || process.env.IS_ZALO_WORKER === 'true') return false;
    return process.env.ZALO_LISTENER === 'off' || !!process.env.K_SERVICE;
  }

  /**
   * Gọi trực tiếp đồng bộ sang tiến trình sungo-zalo-worker trên cùng máy chủ VPS (127.0.0.1:3300/rpc)
   * để thực thi thật trên phiên WebSocket Zalo và nhận kết quả chuẩn xác ngay lập tức.
   */
  async callWorkerRpc(action, payload = {}, timeoutMs = 45_000) {
    if (this.isWorkerMode || process.env.IS_ZALO_WORKER === 'true') {
      return { reachable: false };
    }
    const workerPort = process.env.WORKER_PORT || 3300;
    try {
      const res = await fetch(`http://127.0.0.1:${workerPort}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const json = await res.json().catch(() => null);
      if (!json) {
        return { reachable: false };
      }
      return {
        reachable: true,
        ok: !!json.ok,
        data: json.data,
        error: json.error || null,
        code: json.code || null
      };
    } catch (err) {
      return { reachable: false, error: err?.message || String(err) };
    }
  }

  setSocketIO(io) {
    this.io = io;
  }

  async emitForZalo(accountId, event, payload) {
    if (!this.io || !accountId) return;
    const staffIds = await staffIdsForZalo(accountId);
    if (!staffIds.length) return;
    let target = this.io.to(`staff:${staffIds[0]}`);
    for (const id of staffIds.slice(1)) target = target.to(`staff:${id}`);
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
  async getAccounts(staff, { manage = false } = {}) {
    const access = await zaloAccessMap(staff);
    const staffCompany = String((staff && staff.company_code) || 'HQ').toUpperCase().trim() || 'HQ';
    const isHoldingAdmin = Boolean(staff && staff.is_holding_admin);
    const isAdminManage = Boolean(manage && staff && staff.role === 'admin');
    const filterByCompany = Boolean(staff && (!isHoldingAdmin || staffCompany !== 'HQ'));
    const staffUid = parseInt(String((staff && staff.id) || '').replace(/^erp-/, ''), 10) || 0;
    const params = filterByCompany ? [staffCompany, staffUid] : [];
    // Tài khoản của công ty đang chọn + tài khoản Zalo được phân quyền đích danh cho nhân viên (đi theo nhân viên sang chi nhánh)
    const whereSql = filterByCompany
      ? `WHERE UPPER(COALESCE(a.company_code, 'HQ')) = $1 OR a.id IN (SELECT zalo_account_id FROM zalo_staff_access WHERE user_id = $2)`
      : '';
    const { rows } = await pool.query(`
      SELECT a.id, a.name, a.phone, a.avatar,
        COALESCE(a.company_code, 'HQ') AS company_code,
        CASE WHEN a.locked_by IS NOT NULL AND a.heartbeat_at > NOW() - INTERVAL '45 seconds' THEN 'connected' ELSE a.status END AS status,
        a.last_error, a.locked_by, a.created_at,
        (
          SELECT o.user_id
          FROM zalo_staff_access o
          WHERE o.zalo_account_id = a.id AND o.level = 'owner'
          ORDER BY o.user_id ASC LIMIT 1
        ) AS owner_staff_id,
        (
          SELECT STRING_AGG(COALESCE(NULLIF(u.full_name, ''), u.username), ', ' ORDER BY CASE sa.level WHEN 'owner' THEN 0 WHEN 'chat' THEN 1 ELSE 2 END, u.id ASC)
          FROM zalo_staff_access sa
          JOIN users u ON u.id = sa.user_id
          WHERE sa.zalo_account_id = a.id
        ) AS owner_name,
        (
          SELECT COALESCE(json_agg(json_build_object(
            'user_id', u.id,
            'name', COALESCE(NULLIF(u.full_name, ''), u.username),
            'username', u.username,
            'level', sa.level
          ) ORDER BY CASE sa.level WHEN 'owner' THEN 0 WHEN 'chat' THEN 1 ELSE 2 END, u.id ASC), '[]'::json)
          FROM zalo_staff_access sa
          JOIN users u ON u.id = sa.user_id
          WHERE sa.zalo_account_id = a.id
        ) AS assigned_staff,
        (SELECT COUNT(*) FROM zalo_customers c WHERE c.zalo_account_id = a.id) AS customer_count,
        (SELECT COUNT(*) FROM zalo_customers c WHERE c.zalo_account_id = a.id AND c.unread_count > 0) AS unread_chats
      FROM zalo_accounts a
      ${whereSql}
      ORDER BY a.created_at ASC
    `, params);
    const rank = { owner: 0, admin: 1, chat: 2, view: 3 };
    return rows
      .filter(a => isAdminManage || access.has(a.id))
      .map(a => ({ ...a, my_level: access.get(a.id) || (isAdminManage ? 'admin' : null) }))
      .sort((x, y) => (rank[x.my_level] ?? 9) - (rank[y.my_level] ?? 9));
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

  async startQRLogin(accountId, name, ownerStaffId = null, grantedBy = null, companyCode = 'HQ') {
    const isNew = !accountId;
    const cleanCompany = String(companyCode || 'HQ').toUpperCase().trim() || 'HQ';
    if (!accountId) {
      accountId = 'zalo-' + uuidv4().slice(0, 8);
      await pool.query(`
        INSERT INTO zalo_accounts (id, name, phone, avatar, status, company_code, created_at, updated_at)
        VALUES ($1, $2, '', '', 'connecting', $3, NOW(), NOW())
      `, [accountId, name || 'Tài khoản Zalo mới', cleanCompany]);
      if (ownerStaffId) {
        const uid = parseInt(String(ownerStaffId).replace(/^erp-/, ''), 10);
        const granter = grantedBy ? parseInt(String(grantedBy).replace(/^erp-/, ''), 10) : null;
        await pool.query(
          "INSERT INTO zalo_staff_access (user_id, zalo_account_id, level, granted_by) VALUES ($1, $2, 'owner', $3) ON CONFLICT (user_id, zalo_account_id) DO UPDATE SET level = 'owner'",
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
      this.callWorkerRpc('restoreAccount', { accountId, force: true }, 15_000).catch(() => {});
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

    // Dọn dẹp kết nối cũ nếu đang tồn tại trong bộ nhớ để tránh 2 WebSocket đá nhau
    const prevEntry = this.live.get(accountId);
    if (prevEntry && prevEntry.api !== api) {
      if (prevEntry.heartbeatTimer) clearInterval(prevEntry.heartbeatTimer);
      try {
        prevEntry.api.listener.removeAllListeners('closed');
        prevEntry.api.listener.stop();
      } catch { /* ignore */ }
      this.live.delete(accountId);
    }

    const heartbeatTimer = this.startHeartbeat(accountId);

    const entry = {
      api, ownId, reconnectTries: 0, heartbeatTimer,
      queue: new SendQueue({ perHour: CONFIG.ZALO_MAX_PER_HOUR, manualPerHour: CONFIG.ZALO_MANUAL_MAX_PER_HOUR || 600, maxPending: 200 })
    };
    this.live.set(accountId, entry);

    const l = api.listener;
    l.on('message', m => { try { this.onMessage(accountId, m); } catch (e) { console.error('[Zalo] onMessage', e); } });
    l.on('old_messages', (msgs, threadType) => { try { this.onOldMessages(accountId, msgs, threadType); } catch (e) { console.error('[Zalo] onOldMessages', e); } });
    l.on('undo', u => { try { this.onUndo(accountId, u); } catch (e) { console.error('[Zalo] onUndo', e); } });
    l.on('seen_messages', list => { try { this.onSeenMessages(accountId, ownId, list); } catch (e) { console.error('[Zalo] onSeenMessages', e); } });
    l.on('error', e => console.error(`[Zalo] ${accountId} listener error:`, e?.message || e));
    l.on('closed', (code, reason) => this.onClosed(accountId, code, reason, api));
    l.on('cipher_key', () => {
      setTimeout(() => {
        try {
          l.requestOldMessages(ThreadType.User, null);
          l.requestOldMessages(ThreadType.Group, null);
        } catch { /* ignore */ }
      }, 1500).unref?.();
    });
    l.start({ retryOnClose: true });

    await this.setStatus(accountId, 'connected');
    const acc = await this.getSafeAccount(accountId);
    this.notify('success', 'Zalo đã kết nối', `${acc?.name || accountId} đang nhận tin nhắn thật.`, accountId);
    console.log(`✅ [Zalo] ${acc?.name || accountId} (${ownId}) đã kết nối (Instance: ${this.instanceId})`);
  }

  async onSeenMessages(accountId, ownId, seenList) {
    if (!Array.isArray(seenList) || seenList.length === 0) return;
    const ownStr = String(ownId || '').trim();
    const threadIds = new Set();

    for (const s of seenList) {
      if (!s) continue;
      const d = s.data || {};
      const seenUids = Array.isArray(d.seenUids) ? d.seenUids.map(String) : [];
      const isReadBySelf = Boolean(
        s.isSelf === true ||
        (ownStr && seenUids.includes(ownStr)) ||
        (ownStr && String(d.uidFrom || '') === ownStr && String(d.idTo || '') && String(d.idTo) !== ownStr)
      );
      if (!isReadBySelf) continue;

      const tid = String(s.threadId || d.groupId || d.idTo || d.uidFrom || '').trim();
      if (tid && tid !== ownStr) threadIds.add(tid);
    }

    if (threadIds.size === 0) return;
    const idsArr = Array.from(threadIds);
    try {
      const upd = await pool.query(
        `UPDATE zalo_customers
         SET unread_count = 0, updated_at = NOW()
         WHERE zalo_account_id = $1 AND zalo_user_id = ANY($2::text[]) AND unread_count > 0
         RETURNING id, zalo_user_id`,
        [accountId, idsArr]
      );
      if (upd.rows.length > 0) {
        console.log(`👁️ [Zalo Seen Sync] ${accountId}: tự gỡ chấm đỏ ${upd.rows.length} hội thoại đã xem trên app Zalo gốc`);
        for (const r of upd.rows) {
          this.emit('seen_sync', { accountId, customerId: r.id, zaloUserId: r.zalo_user_id });
        }
      }
    } catch (err) {
      console.warn('[Zalo] onSeenMessages DB update warning:', err.message);
    }
  }

  async onClosed(accountId, code, reason, closedApi = null) {
    const entry = this.live.get(accountId);
    // Nếu sự kiện đóng đến từ một kết nối cũ đã bị thay thế bởi kết nối mới -> bỏ qua hoàn toàn
    if (closedApi && entry && entry.api !== closedApi) {
      return;
    }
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

  async restore(accountId, tries = 0, { force = false } = {}) {
    if (this.isWebOnly()) {
      return false;
    }
    if (this.restoringSet.has(accountId)) {
      return false;
    }
    if (this.live.has(accountId) && !force) {
      return true;
    }
    this.restoringSet.add(accountId);
    try {
      if (force && this.live.has(accountId)) {
        const old = this.live.get(accountId);
        if (old?.heartbeatTimer) clearInterval(old.heartbeatTimer);
        try {
          old?.api?.listener?.removeAllListeners('closed');
          old?.api?.listener?.stop();
        } catch { /* ignore */ }
        this.live.delete(accountId);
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
    } finally {
      this.restoringSet.delete(accountId);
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
    if (this.isWebOnly()) {
      await this.callWorkerRpc('disconnectAccount', { accountId }, 10_000).catch(() => {});
    }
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
    if (!e) {
      if (this.isWebOnly()) {
        await this.callWorkerRpc('refreshProfile', { accountId, customerId, uid }, 15_000).catch(() => {});
      }
      return;
    }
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

  describeContent(content, msgType = '', rawMsgData = null) {
    const INTERNAL_TITLES = new Set([
      'sendbubblemessage', 'sendmsg', 'sendtask', 'recomm.bubble', 'recomm.card',
      'recomm.misscall', 'recomm.link', 'zinstant', 'zinstant.bankcard',
      'zinstant.transfer', 'zinstant.invoice', 'zinstant.qr', 'null', 'undefined'
    ]);
    const cleanTitle = (val) => {
      if (typeof val !== 'string') return '';
      const t = val.trim();
      if (!t || INTERNAL_TITLES.has(t.toLowerCase()) || /^send[A-Z]\w*Message$/i.test(t)) return '';
      return t;
    };
    const parseJsonSafe = (val) => {
      if (!val) return null;
      if (typeof val === 'object') return val;
      if (typeof val === 'string') {
        const t = val.trim();
        if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
          try { return JSON.parse(t); } catch { return null; }
        }
      }
      return null;
    };

    if (typeof content === 'string') {
      const trimmed = content.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          content = JSON.parse(trimmed);
        } catch { /* keep as string */ }
      }
    }
    if (typeof content === 'string') {
      const cleaned = cleanTitle(content);
      return {
        text: cleaned || '💬 [Tin nhắn tương tác Zalo]',
        type: 'text',
        url: null,
        name: null,
        size: null
      };
    }
    if (content && typeof content === 'object') {
      const c = content;
      const paramsObj = parseJsonSafe(c.params);
      const rawDesc = typeof c.description === 'string' ? c.description.trim() : '';
      const descObj = parseJsonSafe(rawDesc);
      const plainDesc = descObj ? '' : cleanTitle(rawDesc);

      // 1. Danh thiếp Zalo (Contact Card: chat.recommended / chat.forward có phone hoặc contactUid)
      const cardPhone = descObj?.phone || paramsObj?.phone || c.phone || '';
      const isContactCard = Boolean(
        c.contactUid ||
        c.action === 'recomm.card' ||
        msgType === 'chat.forward' ||
        (msgType === 'chat.recommended' && (cardPhone || descObj?.qrCodeUrl))
      );
      if (isContactCard) {
        const contactName = cleanTitle(c.title) || cleanTitle(descObj?.name) || cleanTitle(paramsObj?.name) || (!cardPhone && cleanTitle(descObj?.caption)) || '';
        const cardText = `📇 [Danh thiếp Zalo] ${contactName || 'Liên hệ'}${cardPhone ? ' • SĐT: ' + cardPhone : ''}`;
        return { text: cardText, type: 'text', url: null, name: null, size: null };
      }

      // 2. Nhãn dán Sticker (chat.sticker)
      const stickerId = c.id || c.stickerId || paramsObj?.id || paramsObj?.stickerId || null;
      if (msgType === 'chat.sticker' || c.catId !== undefined || c.cateId !== undefined) {
        const stickerUrl = (typeof c.href === 'string' && c.href) || (typeof c.url === 'string' && c.url) ||
          (stickerId ? `https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=${stickerId}&size=130` : null);
        return {
          text: plainDesc || '[Nhãn dán Sticker]',
          type: stickerUrl ? 'image' : 'text',
          url: stickerUrl,
          name: stickerUrl ? `Sticker_${stickerId || 'zalo'}.webp` : null,
          size: null,
          stickerId
        };
      }

      // 3. Chia sẻ vị trí (chat.location.new)
      const lat = paramsObj?.latitude ?? descObj?.latitude ?? c.latitude;
      const lng = paramsObj?.longitude ?? descObj?.longitude ?? c.longitude;
      if (msgType === 'chat.location.new' || (lat !== undefined && lng !== undefined)) {
        const locLabel = cleanTitle(c.title) || plainDesc || cleanTitle(paramsObj?.address) || cleanTitle(paramsObj?.name) || '';
        const mapsUrl = (lat !== undefined && lng !== undefined) ? `https://www.google.com/maps?q=${lat},${lng}` : (c.href || '');
        return {
          text: `📍 [Vị trí] ${locLabel ? locLabel + ' - ' : ''}${mapsUrl}`.trim(),
          type: 'text',
          url: null,
          name: null,
          size: null
        };
      }

      // 4. Bình chọn nhóm (group.poll)
      if (msgType === 'group.poll') {
        const q = cleanTitle(paramsObj?.question) || plainDesc || cleanTitle(c.title) || 'Bình chọn nhóm';
        return { text: `📊 [Bình chọn] ${q}`, type: 'text', url: null, name: null, size: null };
      }

      // 5. Thông báo cuộc gọi Zalo / Cuộc gọi nhỡ (voip / call bubble)
      const actionStr = String(c.action || '').toLowerCase();
      if (actionStr.includes('call') || actionStr.includes('voip') || paramsObj?.calltype !== undefined || paramsObj?.callId !== undefined || msgType?.includes('call')) {
        const callDesc = plainDesc || cleanTitle(paramsObj?.desc) || cleanTitle(paramsObj?.description) || cleanTitle(paramsObj?.message) || cleanTitle(rawMsgData?.notify) || '';
        return {
          text: `📞 ${callDesc || '[Cuộc gọi Zalo từ khách hàng]'}`,
          type: 'text',
          url: null,
          name: null,
          size: null
        };
      }

      // 6. Trích xuất nội dung chữ từ các trường của tin nhắn phức hợp / Bubble Message / Media
      const isFileMsg = msgType?.includes('file') || c.type === 'file' || !!paramsObj?.fileId || !!paramsObj?.fileSize;
      const extractedText = (isFileMsg ? (cleanTitle(c.title) || cleanTitle(paramsObj?.fileName) || cleanTitle(c.fileName) || plainDesc) : '') ||
        plainDesc ||
        cleanTitle(c.title) ||
        cleanTitle(c.msg) ||
        cleanTitle(c.message) ||
        cleanTitle(c.text) ||
        cleanTitle(c.caption) ||
        cleanTitle(descObj?.message || descObj?.msg || descObj?.text || descObj?.description || descObj?.caption || descObj?.title) ||
        cleanTitle(
          paramsObj?.customMsg?.msg?.vi ||
          paramsObj?.customMsg?.msg?.en ||
          paramsObj?.item?.content ||
          paramsObj?.message ||
          paramsObj?.msg ||
          paramsObj?.text ||
          paramsObj?.desc ||
          paramsObj?.description ||
          paramsObj?.caption ||
          paramsObj?.title ||
          paramsObj?.fileName ||
          c.fileName
        ) ||
        cleanTitle(rawMsgData?.notify) ||
        '';

      const hdPhotoUrl = msgType === 'chat.photo' ? (paramsObj?.hd || paramsObj?.rawUrl || paramsObj?.oriUrl || '') : '';
      const href = hdPhotoUrl || (typeof c.href === 'string' ? c.href : (c.url || c.link || c.hdUrl || c.normalUrl || paramsObj?.fileUrl || c.thumb || ''));
      const thumb = typeof c.thumb === 'string' ? c.thumb : '';
      const finalUrl = href || thumb || null;
      const fallbackUrls = [...new Set(
        [paramsObj?.hd, paramsObj?.rawUrl, paramsObj?.oriUrl, c.href, c.hdUrl, c.normalUrl, c.url, c.link, paramsObj?.fileUrl, c.thumb]
          .filter(u => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
          .map(u => u.trim())
      )];

      const isVideo = msgType?.includes('video') || c.type === 'video' || /\.(mp4|webm|mov|m4v|avi|mkv)(\?.*)?$/i.test(finalUrl || extractedText);
      const isAudio = !isVideo && (msgType?.includes('voice') || msgType?.includes('audio') || c.type === 'voice' || c.type === 'audio' || /\.(mp3|wav|ogg|m4a|aac)(\?.*)?$/i.test(finalUrl || extractedText));
      const isImg = !isVideo && !isAudio && (msgType?.includes('photo') || msgType?.includes('gif') || msgType?.includes('doodle') || c.type === 'photo' || /\.(jpg|jpeg|png|webp|gif|bmp)(\?.*)?$/i.test(finalUrl || extractedText));
      const isLinkMsg = msgType === 'chat.recommended' || msgType === 'chat.link' || actionStr === 'recomm.link';
      const isFile = !isVideo && !isAudio && !isImg && !isLinkMsg && (isFileMsg || (!!finalUrl && msgType !== 'chat.ecard' && msgType !== 'chat.webcontent'));

      let finalType = 'text';
      if (isVideo) finalType = 'video';
      else if (isAudio) finalType = 'audio';
      else if (isImg) finalType = 'image';
      else if (isFile) finalType = 'file';

      if (isLinkMsg && finalUrl && finalType === 'text') {
        const linkText = extractedText && extractedText !== finalUrl ? `${extractedText}\n${finalUrl}` : finalUrl;
        return { text: linkText.trim(), type: 'text', url: null, name: null, size: null };
      }

      const defaultName = isVideo ? 'Video.mp4' : (isAudio ? 'Ghi-am.mp3' : (isImg ? 'Hinh-anh.jpg' : (isFile ? 'Tai-lieu' : null)));
      let text = extractedText;
      if ((isImg || isVideo) && (text === '1' || text === '0')) {
        text = '';
      }
      if (!text) {
        if (isVideo) text = '[Video]';
        else if (isAudio) text = '[Tin nhắn thoại]';
        else if (isImg) text = '[Hình ảnh]';
        else if (isFile) text = '[Tệp tin]';
        else text = '💬 [Tin nhắn tương tác / Lời chào Zalo]';
      }

      return {
        text: text.trim(),
        type: finalType,
        url: finalType === 'text' ? null : finalUrl,
        fallbackUrls: finalType === 'text' ? [] : fallbackUrls,
        name: finalType === 'text' ? null : (cleanTitle(paramsObj?.fileName || c.fileName || c.title) || defaultName),
        size: paramsObj?.fileSize || c.fileSize || null
      };
    }
    return { text: '[Tin nhắn không hỗ trợ]', type: 'attachment', url: null, name: null, size: null };
  }

  /**
   * Tự động tải media/tập tin từ CDN của Zalo về kho lưu trữ hệ thống (không cần nhân viên bấm).
   * Có chống tải trùng (coalescing) khi nhiều tài khoản Zalo cùng trong 1 nhóm nhận chung 1 ảnh,
   * kiểm tra chặt dung lượng > 64 bytes (tránh lưu file 0 byte khi CDN Zalo chưa đồng bộ kịp),
   * và tự động đồng bộ chéo theo zalo_msg_id + cập nhật sang Workplace nếu đã chia sẻ.
   */
  async archiveMediaLocally(messageId, remoteUrl, originalName, attempt = 1) {
    if (!remoteUrl || typeof remoteUrl !== 'string' || !/^https?:\/\//i.test(remoteUrl)) {
      return null;
    }
    this.archivingPromises = this.archivingPromises || new Map();
    if (this.archivingPromises.has(messageId)) {
      return this.archivingPromises.get(messageId);
    }

    const taskPromise = this._doArchiveMediaLocally(messageId, remoteUrl, originalName, attempt)
      .finally(() => {
        this.archivingPromises.delete(messageId);
      });
    this.archivingPromises.set(messageId, taskPromise);
    return taskPromise;
  }

  async _doArchiveMediaLocally(messageId, remoteUrl, originalName, attempt = 1) {
    const MAX_BYTES = 80 * 1024 * 1024;
    const MIN_VALID_BYTES = 64;
    try {
      // 1. Kiểm tra xem tin nhắn này (hoặc tin nhắn anh em cùng zalo_msg_id từ tài khoản khác trong nhóm) đã có sẵn ảnh hợp lệ trên GCS chưa
      const { rows: msgInfoRows } = await pool.query(
        'SELECT id, zalo_msg_id, attachment_url, attachment_size, is_synced FROM zalo_messages WHERE id = $1',
        [messageId]
      );
      const currentMsg = msgInfoRows[0];
      if (currentMsg?.is_synced && Number(currentMsg.attachment_size) >= MIN_VALID_BYTES && String(currentMsg.attachment_url || '').startsWith('https://storage.googleapis.com/')) {
        return currentMsg.attachment_url;
      }
      const zMsgId = String(currentMsg?.zalo_msg_id || '').trim();
      if (zMsgId) {
        const { rows: siblingRows } = await pool.query(`
          SELECT attachment_url, attachment_size, attachment_name
          FROM zalo_messages
          WHERE zalo_msg_id = $1 AND id != $2
            AND is_synced = 1 AND COALESCE(attachment_size, 0) >= $3
            AND attachment_url LIKE 'https://storage.googleapis.com/%'
          ORDER BY attachment_size DESC LIMIT 1
        `, [zMsgId, messageId, MIN_VALID_BYTES]);
        if (siblingRows.length > 0) {
          const sib = siblingRows[0];
          await this._applyArchivedMediaToMessageAndSiblings(messageId, zMsgId, sib.attachment_url, Number(sib.attachment_size), sib.attachment_name || originalName);
          return sib.attachment_url;
        }
      }

      // 2. Nếu một tài khoản Zalo khác đang tải chính URL này cùng lúc -> chờ dùng chung kết quả để không bị CDN Zalo trả 0 byte do gọi dồn dập
      this.archivingByUrlPromises = this.archivingByUrlPromises || new Map();
      let uploadOutcomePromise = this.archivingByUrlPromises.get(remoteUrl);
      if (!uploadOutcomePromise) {
        uploadOutcomePromise = (async () => {
          const candidateUrls = [...new Set([
            remoteUrl,
            ...((this.mediaFallbackUrls && this.mediaFallbackUrls.get(messageId)) || [])
          ].filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)))];

          let buf = null;
          let mime = 'application/octet-stream';
          let lastFetchErr = null;

          for (const urlToTry of candidateUrls) {
            try {
              const res = await fetch(urlToTry, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                  'Referer': 'https://chat.zalo.me/',
                  'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
                },
                signal: AbortSignal.timeout(60000)
              });
              if (!res.ok) {
                lastFetchErr = new Error(`HTTP ${res.status}`);
                continue;
              }
              const declared = Number(res.headers.get('content-length') || 0);
              if (declared > MAX_BYTES) throw Object.assign(new Error('Tệp quá lớn để lưu tự động'), { permanent: true });
              const candidateBuf = Buffer.from(await res.arrayBuffer());
              if (candidateBuf.length > MAX_BYTES) throw Object.assign(new Error('Tệp quá lớn để lưu tự động'), { permanent: true });
              const candidateMime = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
              if (/text\/html/i.test(candidateMime)) {
                lastFetchErr = new Error('Liên kết trả về trang web, không phải tệp');
                continue;
              }
              if (candidateBuf.length < MIN_VALID_BYTES) {
                lastFetchErr = new Error(`CDN Zalo trả về tệp rỗng (${candidateBuf.length} byte), chờ đồng bộ lại`);
                continue;
              }
              buf = candidateBuf;
              mime = candidateMime;
              break;
            } catch (fetchErr) {
              if (fetchErr.permanent) throw fetchErr;
              lastFetchErr = fetchErr;
            }
          }

          if (!buf || buf.length < MIN_VALID_BYTES) {
            throw lastFetchErr || new Error('Không tải được dữ liệu hợp lệ từ CDN Zalo');
          }

          const MIME_EXT = {
            'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic',
            'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
            'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
            'application/pdf': '.pdf'
          };
          let ext = path.extname(originalName || '').toLowerCase();
          if (!ext || ext.length > 5) {
            ext = path.extname(remoteUrl.split('?')[0]).toLowerCase();
            if (!ext || ext.length > 5) ext = MIME_EXT[mime] || '.jpg';
          }
          if (ext === '.jpg' && (mime === 'application/octet-stream' || !mime)) {
            mime = 'image/jpeg';
          }
          const base = path.basename(originalName || 'zalo_media', path.extname(originalName || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
          const filename = `${Date.now()}_${base.slice(0, 30) || 'zalo_media'}${ext}`;

          const uploadRes = await googleDriveService.uploadFile({
            buffer: buf,
            originalname: filename,
            mimetype: mime,
            subfolder: 'zalo/media'
          });

          const permanentUrl = uploadRes?.url || `/uploads/zalo/media/${filename}`;
          const finalSize = Number(uploadRes?.size) || buf.length;
          return { permanentUrl, finalSize, filename };
        })().finally(() => {
          this.archivingByUrlPromises.delete(remoteUrl);
        });
        this.archivingByUrlPromises.set(remoteUrl, uploadOutcomePromise);
      }

      const { permanentUrl, finalSize, filename } = await uploadOutcomePromise;
      this.mediaFallbackUrls?.delete(messageId);
      await this._applyArchivedMediaToMessageAndSiblings(messageId, zMsgId, permanentUrl, finalSize, filename);
      return permanentUrl;
    } catch (err) {
      console.warn(`[Zalo Media Archive] Lần ${attempt} không tải được ${remoteUrl}:`, err.message);
      if (!err.permanent && attempt < 4) {
        const delayMs = attempt === 1 ? 2500 : (attempt === 2 ? 6000 : 15000);
        setTimeout(() => this.archiveMediaLocally(messageId, remoteUrl, originalName, attempt + 1).catch(() => {}), delayMs).unref();
      } else {
        this.archiveFails = this.archiveFails || new Map();
        const nextFails = err.permanent ? 999 : (this.archiveFails.get(messageId) || 0) + 1;
        this.archiveFails.set(messageId, nextFails);
        if (err.permanent || nextFails >= 4) {
          await pool.query('UPDATE zalo_messages SET is_synced = -1 WHERE id = $1 AND COALESCE(is_synced, 0) = 0', [messageId]).catch(() => {});
        }
      }
      return null;
    }
  }

  async _applyArchivedMediaToMessageAndSiblings(messageId, zMsgId, permanentUrl, finalSize, filename) {
    const targetIds = [messageId];
    if (zMsgId) {
      const { rows: sibs } = await pool.query(`
        SELECT id FROM zalo_messages
        WHERE zalo_msg_id = $1 AND id != $2
          AND (COALESCE(is_synced, 0) = 0 OR COALESCE(attachment_size, 0) = 0)
      `, [zMsgId, messageId]);
      for (const s of sibs) targetIds.push(s.id);
    }

    const { rows: updatedRows } = await pool.query(`
      UPDATE zalo_messages
      SET attachment_url = $1,
          attachment_size = CASE WHEN COALESCE(attachment_size, 0) = 0 THEN $2 ELSE attachment_size END,
          is_synced = 1,
          attachment_name = COALESCE(NULLIF(attachment_name, ''), $4)
      WHERE id = ANY($3::text[])
      RETURNING *
    `, [permanentUrl, finalSize, targetIds, filename]);

    for (const updatedMsg of updatedRows) {
      // Nếu tin nhắn này đã từng được chia sẻ sang Workplace khi ảnh còn lỗi/0 byte -> tự động sửa lại ảnh trên Workplace
      if (updatedMsg.workplace_msg_id) {
        try {
          const { rows: wpRows } = await pool.query('SELECT id, channel_id, attachments FROM workplace_messages WHERE id = $1', [updatedMsg.workplace_msg_id]);
          if (wpRows.length > 0 && Array.isArray(wpRows[0].attachments) && wpRows[0].attachments.length > 0) {
            const fixedAtts = wpRows[0].attachments.map((att, idx) => idx === 0 ? {
              ...att,
              url: permanentUrl,
              size: finalSize || att.size || 0
            } : att);
            await pool.query('UPDATE workplace_messages SET attachments = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(fixedAtts), wpRows[0].id]);
            try { require('../../api/workplace.route').bumpConversationVersion(wpRows[0].channel_id, null, null); } catch {}
          }
        } catch (wpErr) {
          console.warn('[Zalo Media Archive -> Workplace Sync]', wpErr.message);
        }
      }

      const { rows: convRows } = await pool.query('SELECT customer_id FROM zalo_conversations WHERE id = $1', [updatedMsg.conversation_id]);
      if (convRows.length > 0) {
        this.emitForCustomer(convRows[0].customer_id, 'message_updated', { message: updatedMsg });
        this.emitForCustomer(convRows[0].customer_id, 'conversation_updated', { conversationId: updatedMsg.conversation_id });
      }
    }
  }

  /** Quét bù: tự lưu những media đến trong 30 ngày gần đây mà chưa lưu được + tự chữa các bản ghi 0 byte từ bản ghi anh em cùng zalo_msg_id */
  async sweepUnarchivedMedia() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      // A. Tự động chữa lành các tin nhắn bị 0 byte nếu có bản ghi anh em cùng zalo_msg_id đã tải thành công
      const { rows: healable } = await pool.query(`
        SELECT z1.id, z1.zalo_msg_id, z2.attachment_url, z2.attachment_size, z2.attachment_name
        FROM zalo_messages z1
        JOIN LATERAL (
          SELECT attachment_url, attachment_size, attachment_name
          FROM zalo_messages s
          WHERE s.zalo_msg_id = z1.zalo_msg_id
            AND s.id != z1.id
            AND COALESCE(s.attachment_size, 0) > 64
            AND s.attachment_url LIKE 'https://storage.googleapis.com/%'
          ORDER BY s.attachment_size DESC LIMIT 1
        ) z2 ON true
        WHERE z1.message_type IN ('image', 'file')
          AND z1.attachment_url IS NOT NULL AND z1.attachment_url != ''
          AND z1.zalo_msg_id IS NOT NULL AND z1.zalo_msg_id != ''
          AND COALESCE(z1.attachment_size, 0) = 0
          AND z1.created_at > NOW() - INTERVAL '30 days'
        LIMIT 50
      `);
      for (const h of healable) {
        await this._applyArchivedMediaToMessageAndSiblings(h.id, h.zalo_msg_id, h.attachment_url, Number(h.attachment_size), h.attachment_name);
      }

      // B. Quét các media chưa lưu lên GCS
      const { rows } = await pool.query(`
        SELECT id, attachment_url, attachment_name FROM zalo_messages
        WHERE COALESCE(is_synced, 0) = 0 AND COALESCE(is_recalled, 0) = 0
          AND attachment_url ~* '^https?://' AND attachment_url NOT LIKE 'https://storage.googleapis.com/%'
          AND created_at > NOW() - INTERVAL '30 days'
        ORDER BY created_at DESC LIMIT 20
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

  async onOldMessages(accountId, msgs, threadType) {
    if (!Array.isArray(msgs) || msgs.length === 0) return;
    const entry = this.live.get(accountId);
    const sorted = [...msgs].sort((a, b) => Number(a?.data?.ts || 0) - Number(b?.data?.ts || 0));
    let minMsgId = null;
    let insertedCount = 0;

    for (const m of sorted) {
      const mid = m?.data?.msgId ? String(m.data.msgId) : '';
      if (mid && /^\d+$/.test(mid)) {
        try {
          if (!minMsgId || BigInt(mid) < BigInt(minMsgId)) minMsgId = mid;
        } catch { /* ignore */ }
      }
      try {
        const res = await this.onMessage(accountId, m, { fromHistory: true });
        if (res?.inserted) insertedCount++;
      } catch (err) {
        console.warn('[Zalo onOldMessages item]', err?.message || err);
      }
    }

    if (entry && insertedCount > 0) {
      entry.syncMessageCounter = (entry.syncMessageCounter || 0) + insertedCount;
    }

    // Nếu đang trong phiên quét nhiều trang tin nhắn cũ từ Cloud Zalo -> tiếp tục lấy trang trước đó
    if (entry?.oldMsgPagesLeft && entry.oldMsgPagesLeft[threadType] > 0 && minMsgId) {
      entry.oldMsgPagesLeft[threadType]--;
      setTimeout(() => {
        try {
          entry.api?.listener?.requestOldMessages(threadType, minMsgId);
        } catch { /* ignore */ }
      }, 350).unref?.();
    }

    if (insertedCount > 0) {
      this.emitForZalo(accountId, 'conversation_updated', {});
    }
  }

  async onMessage(accountId, m, { fromHistory = false } = {}) {
    if (!m || !m.data) return { inserted: false };
    const isGroup = m.type === ThreadType.Group;
    if (m.type !== ThreadType.User && !isGroup) return { inserted: false };

    // Nếu gói tin là lệnh thu hồi (deleteMsg) nằm trong lịch sử
    if (m.data.content && typeof m.data.content === 'object' && ('deleteMsg' in m.data.content || m.data.msgType === 'chat.undo')) {
      await this.onUndo(accountId, { data: m.data }).catch(() => {});
      return { inserted: false };
    }

    const uid = String(m.threadId || '');
    if (!uid || uid === '0') return { inserted: false };
    const zMsgId = String(m.data.msgId || '');
    const cliId = String(m.data.cliMsgId || '');

    // Giờ thật của tin nhắn theo Zalo (ms). Cho phép giữ nguyên giờ gốc của mọi tin nhắn từ năm 2020 trở lại đây
    const zTs = Number(m.data.ts);
    const nowMs = Date.now();
    const msgAt = (Number.isFinite(zTs) && zTs > 1577836800_000 && zTs <= nowMs + 60_000)
      ? new Date(zTs) : new Date(nowMs);

    if (zMsgId) {
      const { rows: existRows } = await pool.query(
        'SELECT id, zalo_cli_msg_id FROM zalo_messages WHERE zalo_account_id = $1 AND zalo_msg_id = $2',
        [accountId, zMsgId]
      );
      if (existRows.length > 0) {
        if (cliId && !existRows[0].zalo_cli_msg_id) {
          await pool.query('UPDATE zalo_messages SET zalo_cli_msg_id = $1 WHERE id = $2', [cliId, existRows[0].id]);
        }
        return { inserted: false };
      }
    }

    let { text, type, url: attachUrl, fallbackUrls, name: attachName, size: attachSize, stickerId } = this.describeContent(m.data.content, m.data.msgType, m.data);

    // Nếu là sticker Zalo, thử lấy link WebP/PNG độ nét cao từ getStickersDetail
    if (stickerId && this.live.get(accountId)?.api?.getStickersDetail) {
      try {
        const details = await this.live.get(accountId).api.getStickersDetail([ Number(stickerId) ]);
        const d = Array.isArray(details) ? details[0] : null;
        const realStickerUrl = d?.stickerWebpUrl || d?.stickerUrl || d?.stickerSpriteUrl;
        if (realStickerUrl) {
          attachUrl = realStickerUrl;
          type = 'image';
        }
      } catch { /* giữ fallback URL */ }
    }

    const { customer, conv } = await this.ensureCustomer(accountId, uid, isGroup ? '' : (m.isSelf ? '' : m.data.dName), isGroup);
    if (!customer || !conv) return { inserted: false };

    if (m.isSelf && !fromHistory) {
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
        return { inserted: false };
      }
    }

    // Khi đồng bộ lịch sử: chống trùng lặp với các tin nhắn đã gửi qua CRM nhưng chưa kịp ghi zalo_msg_id
    if (fromHistory && conv) {
      const { rows: dupRows } = await pool.query(`
        SELECT id FROM zalo_messages
        WHERE conversation_id = $1 AND content = $2
          AND ABS(EXTRACT(EPOCH FROM (created_at - $3::timestamptz))) < 20
        LIMIT 1
      `, [conv.id, text, msgAt]);
      if (dupRows.length > 0) {
        if (zMsgId || cliId) {
          await pool.query(
            'UPDATE zalo_messages SET zalo_msg_id = COALESCE(NULLIF(zalo_msg_id, \'\'), $1), zalo_cli_msg_id = COALESCE(NULLIF(zalo_cli_msg_id, \'\'), $2) WHERE id = $3',
            [zMsgId, cliId, dupRows[0].id]
          );
        }
        return { inserted: false };
      }
    }

    const memberName = isGroup && !m.isSelf ? (String(m.data.dName || '').trim() || 'Thành viên') : null;
    const msgId = 'msg-' + uuidv4();
    if (Array.isArray(fallbackUrls) && fallbackUrls.length > 1) {
      this.mediaFallbackUrls = this.mediaFallbackUrls || new Map();
      this.mediaFallbackUrls.set(msgId, fallbackUrls);
    }
    const isCloud = attachUrl && (attachUrl.startsWith('https://storage.googleapis.com/') || attachUrl.startsWith('/uploads/'));

    // Xử lý trích dẫn (quote / reply) khi khách hàng trả lời tin nhắn
    let replyToId = null;
    let replyToSender = null;
    let replyToContent = null;
    if (m.data.quote) {
      const qGlobalId = String(m.data.quote.globalMsgId || '');
      const qCliId = String(m.data.quote.cliMsgId || '');
      replyToSender = String(m.data.quote.fromD || '').trim() || null;
      replyToContent = String(m.data.quote.msg || '').trim() || null;
      if (conv && (qGlobalId || qCliId)) {
        try {
          const { rows: qRows } = await pool.query(`
            SELECT id, sender_name, content FROM zalo_messages
            WHERE conversation_id = $1 AND ((zalo_msg_id = $2 AND $2 != '') OR (zalo_cli_msg_id = $3 AND $3 != ''))
            LIMIT 1
          `, [conv.id, qGlobalId, qCliId]);
          if (qRows.length > 0) {
            replyToId = qRows[0].id;
            replyToSender = replyToSender || qRows[0].sender_name;
            replyToContent = replyToContent || qRows[0].content;
          }
        } catch { /* ignore quote lookup error */ }
      }
    }

    await pool.query(`
      INSERT INTO zalo_messages (
        id, conversation_id, zalo_account_id, sender_type, sender_id, sender_name,
        content, message_type, attachment_url, attachment_name, attachment_size,
        is_synced, zalo_msg_id, zalo_cli_msg_id, reply_to_id, reply_to_sender, reply_to_content, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    `, [
      msgId, conv.id, accountId,
      m.isSelf ? 'staff' : 'customer',
      m.isSelf ? 'zalo-phone' : (isGroup ? String(m.data.uidFrom || customer.id) : customer.id),
      m.isSelf ? 'Gửi từ điện thoại' : (memberName || customer.name),
      text, type, attachUrl, attachName, attachSize, isCloud ? 1 : 0, zMsgId, cliId,
      replyToId, replyToSender, replyToContent, msgAt
    ]);

    if (fromHistory) {
      const preview = (!m.isSelf && memberName) ? `${memberName}: ${text}` : text;
      await pool.query(`
        UPDATE zalo_conversations
        SET last_message = $1,
            last_message_time = $3,
            is_replied = $4,
            updated_at = NOW()
        WHERE id = $2
          AND ($3::timestamptz >= last_message_time OR last_message_time IS NULL OR last_message IS NULL OR last_message = '')
      `, [preview, conv.id, msgAt, m.isSelf ? 1 : 0]);
      await pool.query(`
        UPDATE zalo_customers
        SET last_message_at = GREATEST(COALESCE(last_message_at, $2::timestamptz), $2::timestamptz),
            updated_at = NOW()
        WHERE id = $1
      `, [customer.id, msgAt]);

      if (attachUrl && /^https?:\/\//i.test(attachUrl) && !isCloud) {
        this.archiveMediaLocally(msgId, attachUrl, attachName).catch(() => {});
      }
      return { inserted: true, msgId, convId: conv.id };
    }

    if (m.isSelf) {
      await pool.query(`UPDATE zalo_conversations SET last_message = $1, last_message_time = $3, is_replied = 1, updated_at = NOW() WHERE id = $2 AND ($3::timestamptz >= last_message_time - INTERVAL '15 seconds' OR last_message_time IS NULL OR last_message IS NULL OR last_message = '')`, [text, conv.id, msgAt]);
      await pool.query(`UPDATE zalo_customers SET unread_count = 0, last_message_at = GREATEST(last_message_at, $2::timestamptz), updated_at = NOW() WHERE id = $1`, [customer.id, msgAt]);
    } else {
      await pool.query(`UPDATE zalo_conversations SET last_message = $1, last_message_time = $3, is_replied = 0, updated_at = NOW() WHERE id = $2 AND ($3::timestamptz >= last_message_time - INTERVAL '15 seconds' OR last_message_time IS NULL OR last_message IS NULL OR last_message = '')`, [memberName ? `${memberName}: ${text}` : text, conv.id, msgAt]);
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
    return { inserted: true, msgId, convId: conv.id };
  }

  /* ------------------- Đồng bộ dữ liệu cũ từ Zalo ------------------- */
  async syncAccountHistoryDirect(accountId) {
    let entry = this.live.get(accountId);
    if (!entry && !this.isWebOnly()) {
      await this.restore(accountId).catch(() => {});
      entry = this.live.get(accountId);
    }
    const acc = await this.getSafeAccount(accountId);
    if (!entry) {
      return {
        accountId,
        accountName: acc?.name || accountId,
        connected: false,
        friendsSynced: 0,
        groupsSynced: 0,
        messagesSynced: 0,
        erpMatched: 0,
        error: 'Tài khoản Zalo chưa kết nối hoặc phiên đăng nhập đã hết hạn.'
      };
    }

    let friendsSynced = 0;
    let groupsSynced = 0;
    let erpMatched = 0;
    entry.syncMessageCounter = 0;

    // 1. Đồng bộ Danh sách Biệt danh (Alias) & Toàn bộ Danh bạ Bạn bè (getAllFriends)
    const aliasMap = new Map();
    try {
      if (typeof entry.api.getAliasList === 'function') {
        const aliasRes = await entry.api.getAliasList(500, 1);
        const items = Array.isArray(aliasRes?.items) ? aliasRes.items : (Array.isArray(aliasRes) ? aliasRes : []);
        for (const it of items) {
          if (it?.userId && it?.alias) aliasMap.set(String(it.userId), String(it.alias).trim());
        }
      }
    } catch (e) {
      console.warn(`[Zalo Sync] getAliasList (${accountId}):`, e?.message || e);
    }

    try {
      if (typeof entry.api.getAllFriends === 'function') {
        const friendsRes = await entry.api.getAllFriends(20000, 1);
        const friends = Array.isArray(friendsRes) ? friendsRes : (Array.isArray(friendsRes?.data) ? friendsRes.data : []);

        const { rows: existingCusts } = await pool.query(
          'SELECT id, zalo_user_id, name, phone, avatar, erp_customer_id FROM zalo_customers WHERE zalo_account_id = $1',
          [accountId]
        );
        const custMap = new Map(existingCusts.map(c => [String(c.zalo_user_id), c]));

        for (const f of friends) {
          const uid = String(f?.userId || f?.uid || '').trim();
          if (!uid || uid === '0' || uid === String(entry.ownId)) continue;

          const alias = aliasMap.get(uid) || '';
          const rawName = (alias || f.displayName || f.zaloName || f.username || ('Khách Zalo ' + uid.slice(-4))).trim();
          const avatar = String(f.avatar || '').trim();
          let phone = String(f.phoneNumber || '').trim();
          if (!phone) {
            const mPhone = rawName.match(/(?:\+?84|0)(?:3|5|7|8|9)\d{8}\b/);
            if (mPhone) phone = mPhone[0];
          }

          const rawAction = Number(f.lastActionTime || f.lastUpdateTime || 0);
          const actionAt = (rawAction > 946684800)
            ? new Date(rawAction > 1e12 ? rawAction : rawAction * 1000)
            : new Date('2020-01-01T00:00:00Z');

          const existing = custMap.get(uid);
          if (!existing) {
            const custId = 'cust-' + uuidv4().slice(0, 12);
            const convId = 'conv-' + uuidv4().slice(0, 12);
            await pool.query(`
              INSERT INTO zalo_customers (id, zalo_account_id, zalo_user_id, name, phone, avatar, notes, unread_count, last_message_at, created_at, updated_at, is_group)
              VALUES ($1, $2, $3, $4, $5, $6, '', 0, $7, NOW(), NOW(), FALSE)
              ON CONFLICT (id) DO NOTHING
            `, [custId, accountId, uid, rawName, phone, avatar, actionAt]);

            await pool.query(`
              INSERT INTO zalo_conversations (id, customer_id, zalo_account_id, is_replied, last_message, last_message_time, pinned, created_at, updated_at)
              VALUES ($1, $2, $3, 1, '', $4, 0, NOW(), NOW())
              ON CONFLICT (id) DO NOTHING
            `, [convId, custId, accountId, actionAt]);

            custMap.set(uid, { id: custId, zalo_user_id: uid, name: rawName, phone, avatar, erp_customer_id: null });
            friendsSynced++;
          } else {
            const shouldUpdateName = (alias && existing.name !== alias) || !existing.name || existing.name.startsWith('Khách Zalo');
            const newName = shouldUpdateName ? rawName : existing.name;
            const newPhone = existing.phone || phone;
            const newAvatar = avatar || existing.avatar || '';
            if (newName !== existing.name || newPhone !== existing.phone || newAvatar !== existing.avatar) {
              await pool.query(`
                UPDATE zalo_customers
                SET name = $1, phone = $2, avatar = $3, updated_at = NOW()
                WHERE id = $4
              `, [newName, newPhone, newAvatar, existing.id]);
            }
          }
        }
      }
    } catch (e) {
      console.warn(`[Zalo Sync] getAllFriends (${accountId}):`, e?.message || e);
    }

    // 2. Đồng bộ Toàn bộ Nhóm Zalo (getAllGroups) & Lịch sử tin nhắn Nhóm (getGroupChatHistory)
    try {
      if (typeof entry.api.getAllGroups === 'function') {
        const groupsRes = await entry.api.getAllGroups();
        const groupIds = Object.keys(groupsRes?.gridVerMap || {});
        for (const gid of groupIds) {
          if (!gid) continue;
          try {
            const { customer } = await this.ensureCustomer(accountId, String(gid), '', true);
            if (customer) {
              await this.refreshGroupProfile(accountId, customer.id, String(gid));
              groupsSynced++;
            }
            if (typeof entry.api.getGroupChatHistory === 'function') {
              const hist = await entry.api.getGroupChatHistory(String(gid), 50).catch(() => null);
              const groupMsgs = Array.isArray(hist?.groupMsgs) ? hist.groupMsgs : (Array.isArray(hist) ? hist : []);
              const sortedGroupMsgs = [...groupMsgs].sort((a, b) => Number(a?.data?.ts || 0) - Number(b?.data?.ts || 0));
              for (const gm of sortedGroupMsgs) {
                const r = await this.onMessage(accountId, gm, { fromHistory: true });
                if (r?.inserted) entry.syncMessageCounter = (entry.syncMessageCounter || 0) + 1;
              }
            }
          } catch (gErr) {
            console.warn(`[Zalo Sync] Group ${gid}:`, gErr?.message || gErr);
          }
          await sleep(100);
        }
      }
    } catch (e) {
      console.warn(`[Zalo Sync] getAllGroups (${accountId}):`, e?.message || e);
    }

    // 3. Yêu cầu Máy chủ Đám mây Zalo đẩy các trang Tin nhắn Lịch sử Cá nhân & Nhóm qua WebSocket (cmd 510 & 511)
    try {
      if (entry.api?.listener?.requestOldMessages) {
        entry.oldMsgPagesLeft = {
          [ThreadType.User]: 4,
          [ThreadType.Group]: 4
        };
        entry.api.listener.requestOldMessages(ThreadType.User, null);
        entry.api.listener.requestOldMessages(ThreadType.Group, null);

        // Nếu trong DB đã có zalo_msg_id cũ nhất, yêu cầu thêm trang trước mốc đó
        const { rows: oldestRows } = await pool.query(`
          SELECT m.zalo_msg_id, COALESCE(c.is_group, FALSE) AS is_group
          FROM zalo_messages m
          JOIN zalo_conversations conv ON conv.id = m.conversation_id
          JOIN zalo_customers c ON c.id = conv.customer_id
          WHERE m.zalo_account_id = $1 AND m.zalo_msg_id ~ '^[0-9]+$'
          ORDER BY m.created_at ASC
          LIMIT 20
        `, [accountId]);

        const oldestUserMsg = oldestRows.find(r => !r.is_group)?.zalo_msg_id;
        const oldestGroupMsg = oldestRows.find(r => r.is_group)?.zalo_msg_id;
        if (oldestUserMsg) {
          setTimeout(() => {
            try { entry.api.listener.requestOldMessages(ThreadType.User, oldestUserMsg); } catch {}
          }, 600).unref?.();
        }
        if (oldestGroupMsg) {
          setTimeout(() => {
            try { entry.api.listener.requestOldMessages(ThreadType.Group, oldestGroupMsg); } catch {}
          }, 800).unref?.();
        }

        // Chờ các lô tin nhắn lịch sử từ WebSocket trả về
        await sleep(3800);
      }
    } catch (e) {
      console.warn(`[Zalo Sync] requestOldMessages (${accountId}):`, e?.message || e);
    }

    // 4. Tự động dò khớp khách hàng ERP theo Số điện thoại (hoặc SĐT ghi trong tên gợi nhớ)
    try {
      const { erpSyncService } = require('./erp-sync-service');
      const { rows: unlinkedCusts } = await pool.query(`
        SELECT id, name, phone FROM zalo_customers
        WHERE zalo_account_id = $1 AND erp_customer_id IS NULL AND COALESCE(is_group, FALSE) = FALSE
      `, [accountId]);
      for (const c of unlinkedCusts) {
        let candidatePhone = (c.phone || '').trim();
        if (!candidatePhone && c.name) {
          const m = c.name.match(/(?:\+?84|0)(?:3|5|7|8|9)\d{8}\b/);
          if (m) candidatePhone = m[0];
        }
        if (candidatePhone) {
          const matched = await erpSyncService.autoMatchByPhone(candidatePhone);
          if (matched?.id) {
            await pool.query(
              'UPDATE zalo_customers SET erp_customer_id = $1, phone = COALESCE(NULLIF(phone, \'\'), $2), updated_at = NOW() WHERE id = $3',
              [matched.id, matched.phone || candidatePhone, c.id]
            );
            erpMatched++;
          }
        }
      }
    } catch (e) {
      console.warn(`[Zalo Sync] ERP match (${accountId}):`, e?.message || e);
    }

    // 5. Đồng bộ lại dòng tóm tắt tin nhắn mới nhất (last_message, last_message_time) cho mọi hội thoại của tài khoản này
    try {
      await pool.query(`
        UPDATE zalo_conversations c
        SET last_message = lm.content,
            last_message_time = lm.created_at,
            is_replied = CASE WHEN lm.sender_type = 'staff' THEN 1 ELSE 0 END,
            updated_at = NOW()
        FROM (
          SELECT DISTINCT ON (conversation_id)
            conversation_id, content, created_at, sender_type
          FROM zalo_messages
          WHERE zalo_account_id = $1 AND COALESCE(is_recalled, 0) = 0
          ORDER BY conversation_id, created_at DESC
        ) lm
        WHERE c.id = lm.conversation_id
          AND c.zalo_account_id = $1
          AND (c.last_message IS NULL OR c.last_message = '' OR lm.created_at >= c.last_message_time)
      `, [accountId]);
    } catch (e) {
      console.warn(`[Zalo Sync] Update conversations summary (${accountId}):`, e?.message || e);
    }

    const messagesSynced = entry.syncMessageCounter || 0;
    this.sweepUnarchivedMedia().catch(() => {});
    this.emitForZalo(accountId, 'conversation_updated', {});
    this.emitAll('account_updated', { id: accountId });

    return {
      accountId,
      accountName: acc?.name || accountId,
      connected: true,
      friendsSynced,
      groupsSynced,
      messagesSynced,
      erpMatched
    };
  }

  async syncAccountsHistoryDirect(accountIds = []) {
    const results = [];
    for (const id of accountIds) {
      const r = await this.syncAccountHistoryDirect(id);
      results.push(r);
    }
    return {
      results,
      totalFriendsSynced: results.reduce((s, r) => s + (r.friendsSynced || 0), 0),
      totalGroupsSynced: results.reduce((s, r) => s + (r.groupsSynced || 0), 0),
      totalMessagesSynced: results.reduce((s, r) => s + (r.messagesSynced || 0), 0),
      totalErpMatched: results.reduce((s, r) => s + (r.erpMatched || 0), 0)
    };
  }

  async syncAccountsHistory(accountIds = [], staff = null) {
    if (!Array.isArray(accountIds) || accountIds.length === 0) {
      throw userError('Không có tài khoản Zalo nào để đồng bộ.');
    }

    // Nếu tiến trình hiện tại đang trực tiếp giữ kết nối Zalo -> thực thi ngay
    const hasLocalLive = accountIds.some(id => this.live.has(id));
    if (hasLocalLive || (!this.isWebOnly() && this.live.size > 0)) {
      return await this.syncAccountsHistoryDirect(accountIds);
    }

    // Thử gọi trực tiếp sang tiến trình Worker trên cùng VPS (127.0.0.1:3300)
    const workerPort = process.env.WORKER_PORT || 3300;
    try {
      const res = await fetch(`http://127.0.0.1:${workerPort}/sync-history`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountIds, staffId: staff?.id || null }),
        signal: AbortSignal.timeout(45_000)
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.data) return json.data;
      }
    } catch { /* Nếu gọi từ Cloud Run thì chuyển sang cơ chế PostgreSQL LISTEN/NOTIFY bên dưới */ }

    // Cầu nối từ Cloud Run sang VPS Worker qua PostgreSQL LISTEN / NOTIFY
    const reqId = 'sync-' + uuidv4().slice(0, 10);
    let client;
    try {
      client = await pool.connect();
      await client.query('LISTEN zalo_sync_done');
      const waitPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('TIMEOUT'));
        }, 38_000);
        client.on('notification', msg => {
          if (msg.channel !== 'zalo_sync_done') return;
          try {
            const parsed = JSON.parse(msg.payload || '{}');
            if (parsed.reqId === reqId) {
              clearTimeout(timer);
              resolve(parsed.data);
            }
          } catch { /* ignore */ }
        });
      });

      await pool.query(
        "SELECT pg_notify('zalo_sync_history', $1)",
        [JSON.stringify({ reqId, accountIds, staffId: staff?.id || null })]
      );

      return await waitPromise;
    } catch (e) {
      // Ngay cả khi quá thời gian chờ HTTP, Worker vẫn đang chạy ngầm và sẽ tự đẩy cập nhật qua Socket
      return {
        background: true,
        results: [],
        totalFriendsSynced: 0,
        totalGroupsSynced: 0,
        totalMessagesSynced: 0,
        totalErpMatched: 0,
        message: 'Tiến trình đồng bộ dữ liệu cũ đang được máy chủ Zalo xử lý ngầm và sẽ tự động cập nhật lên danh sách hội thoại.'
      };
    } finally {
      try { await client?.query('UNLISTEN zalo_sync_done'); } catch {}
      try { client?.release(); } catch {}
    }
  }

  async onUndo(accountId, u) {
    const gid = String(u.data?.content?.globalMsgId ?? '');
    const cid = String(u.data?.content?.cliMsgId ?? '');
    const { rows } = await pool.query(`
      SELECT * FROM zalo_messages WHERE zalo_account_id = $1 AND ((zalo_msg_id = $2 AND $2 != '') OR (zalo_cli_msg_id = $3 AND $3 != ''))
    `, [accountId, gid, cid]);
    if (rows.length > 0) await this.recallMessage(rows[0].id, null, { fromZaloEvent: true });
  }

  async recallMessage(messageId, senderStaff = null, { fromZaloEvent = false } = {}) {
    const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
    if (!msgRows.length) throw userError('Tin nhắn không tồn tại');
    const msg = msgRows[0];

    await pool.query(`UPDATE zalo_messages SET is_recalled = 1, recalled_at = NOW() WHERE id = $1`, [messageId]);
    // Huỷ nếu tin đang chờ gửi trong outbox
    await pool.query(`
      UPDATE zalo_outbox SET status = 'cancelled', processed_at = NOW()
      WHERE message_id = $1 AND COALESCE(message_type, '') <> 'recall' AND status = 'pending'
    `, [messageId]).catch(() => {});

    const { rows: updatedRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
    const updated = updatedRows[0];

    // Nếu đây là tin nhắn mới nhất của hội thoại -> cập nhật dòng tóm tắt bên cột trái
    await pool.query(`
      UPDATE zalo_conversations
      SET last_message = '[Tin nhắn đã được thu hồi]', updated_at = NOW()
      WHERE id = $1 AND NOT EXISTS (
        SELECT 1 FROM zalo_messages m2 WHERE m2.conversation_id = $1 AND m2.created_at > $2
      )
    `, [msg.conversation_id, msg.created_at]).catch(() => {});

    const { rows: convRows } = await pool.query('SELECT customer_id, zalo_account_id FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
    if (convRows.length > 0) {
      const conv = convRows[0];
      this.emitForCustomer(conv.customer_id, 'message_recalled', {
        messageId, conversationId: msg.conversation_id, recalledAt: updated.recalled_at, originalContent: msg.content
      });
      this.emitForCustomer(conv.customer_id, 'conversation_updated', { conversationId: msg.conversation_id });

      if (!fromZaloEvent) {
        const entry = this.live.get(conv.zalo_account_id);
        if (entry) {
          await this.executeZaloUndo(messageId).catch(undoErr => {
            console.warn('[Zalo Recall Undo API]', undoErr?.message || undoErr);
          });
        } else if (!this.isWorkerMode && process.env.IS_ZALO_WORKER !== 'true') {
          const rpc = await this.callWorkerRpc('executeZaloUndo', { messageId }, 18_000);
          if (!rpc.reachable) {
            // Đang chạy trên Cloud Run: đẩy lệnh thu hồi sang VPS Worker qua zalo_outbox
            const outboxId = 'out-recall-' + uuidv4();
            await pool.query(`
              INSERT INTO zalo_outbox (
                id, account_id, conversation_id, sender_staff_id, sender_staff_name,
                content, message_type, status, created_at, message_id
              ) VALUES ($1, $2, $3, $4, $5, '[RECALL]', 'recall', 'pending', NOW(), $6)
            `, [
              outboxId,
              conv.zalo_account_id,
              msg.conversation_id,
              Number.isInteger(Number(senderStaff?.id)) ? Number(senderStaff.id) : null,
              senderStaff?.name || 'Nhân viên',
              messageId
            ]);
            pool.query(`NOTIFY zalo_outbox_queue, '${outboxId}'`).catch(() => {});
          }
        }
      }
    }
    return updated;
  }

  async executeZaloUndo(messageId) {
    if (!messageId) return;
    let msg = null;
    // Chờ tối đa ~1.8s nếu tin nhắn vừa gửi tức thì và đang đợi self-echo trả về zalo_msg_id / zalo_cli_msg_id
    for (let i = 0; i < 6; i++) {
      const { rows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
      if (!rows.length) return;
      msg = rows[0];
      if (msg.zalo_msg_id && msg.zalo_cli_msg_id) break;
      await sleep(300);
    }
    if (!msg || !msg.zalo_msg_id) {
      throw userError('Tin nhắn chưa có mã định danh Zalo (zalo_msg_id) để thu hồi trên máy chủ Zalo.');
    }

    const { rows: convRows } = await pool.query('SELECT customer_id, zalo_account_id FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
    if (!convRows.length) return;
    const conv = convRows[0];
    const entry = this.live.get(conv.zalo_account_id);
    if (!entry) throw new ZaloNotConnectedError();

    const { rows: custRows } = await pool.query('SELECT zalo_user_id, is_group FROM zalo_customers WHERE id = $1', [conv.customer_id]);
    if (!custRows.length) return;
    const c = custRows[0];
    const cliMsgId = String(msg.zalo_cli_msg_id || (msg.created_at ? new Date(msg.created_at).getTime() : '0'));

    await entry.api.undo({
      msgId: String(msg.zalo_msg_id),
      cliMsgId
    }, c.zalo_user_id, c.is_group ? ThreadType.Group : ThreadType.User);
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
      await this.syncReactionToZalo(msg, emoji).catch(() => {});
    } else if (!entry && this.isWebOnly() && msg.zalo_msg_id) {
      this.callWorkerRpc('syncReaction', { messageId, emoji }, 12_000).catch(() => {});
    }

    const { rows: convRows } = await pool.query('SELECT customer_id FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
    if (convRows.length > 0) {
      this.emitForCustomer(convRows[0].customer_id, 'message_reactions_updated', {
        messageId, conversationId: msg.conversation_id, reactions
      });
    }

    return { success: true, reactions };
  }

  async syncReactionToZalo(msgOrId, emoji) {
    let msg = typeof msgOrId === 'object' && msgOrId ? msgOrId : null;
    if (!msg) {
      const { rows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [msgOrId]);
      msg = rows[0];
    }
    if (!msg || !msg.zalo_msg_id) return;
    const entry = this.live.get(msg.zalo_account_id);
    if (!entry) return;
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

  /* ------------------- Lấy thành viên nhóm Zalo ------------------ */
  async getGroupMembers(accountId, groupId) {
    const entry = this.live.get(accountId);
    if (!entry) {
      if (this.isWebOnly()) {
        const rpc = await this.callWorkerRpc('getGroupMembers', { accountId, groupId }, 15_000);
        if (rpc.reachable && rpc.ok && Array.isArray(rpc.data)) return rpc.data;
      }
      return [];
    }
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
    attachmentName = fixMojibakeFilename(attachmentName);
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

    let entry = this.live.get(conv.zalo_account_id);
    if (!entry) {
      // 1. Nếu đang chạy trong Worker: thử tự khôi phục phiên ngay lập tức nếu có session_data hợp lệ trong DB
      if (this.isWorkerMode || process.env.IS_ZALO_WORKER === 'true') {
        const { rows: wAccRows } = await pool.query(
          "SELECT status, session_data FROM zalo_accounts WHERE id = $1",
          [conv.zalo_account_id]
        );
        if (wAccRows.length && wAccRows[0].session_data && !['kicked', 'expired'].includes(wAccRows[0].status)) {
          try {
            await this.restore(conv.zalo_account_id, 0, { force: true });
            entry = this.live.get(conv.zalo_account_id);
          } catch { /* ignore */ }
        }
        if (!entry) {
          throw new ZaloNotConnectedError();
        }
      } else if (existingMessageId) {
        throw new ZaloNotConnectedError();
      } else {
        // 2. Đang chạy trên Web Server: ưu tiên gọi đồng bộ trực tiếp sang sungo-zalo-worker (127.0.0.1:3300/rpc)
        // để gửi thật qua Zalo và chỉ trả về "Đã gửi" khi Zalo đã xác nhận thành công!
        const rpcRes = await this.callWorkerRpc('sendMessage', {
          conversationId,
          senderStaff,
          content,
          messageType,
          priority,
          attachments,
          attachmentUrl,
          attachmentName,
          attachmentSize,
          existingMessageId,
          replyToId
        }, 45_000);

        if (rpcRes.reachable) {
          if (rpcRes.ok && rpcRes.data) {
            return rpcRes.data;
          }
          if (rpcRes.code === 'ZaloNotConnectedError') {
            throw new ZaloNotConnectedError();
          }
          throw userError(rpcRes.error || 'Không thể gửi tin nhắn qua Zalo.');
        }

        // 3. Phương án dự phòng (chỉ khi gọi từ Cloud Run xa hoặc Worker đang khởi động lại): đẩy qua zalo_outbox
        const { rows: accRows } = await pool.query('SELECT status, locked_by, locked_at FROM zalo_accounts WHERE id = $1', [conv.zalo_account_id]);
        const isWorkerActive = accRows.length && (
          accRows[0].status === 'connected' ||
          (accRows[0].locked_by && accRows[0].locked_at && new Date(accRows[0].locked_at) > new Date(Date.now() - 3 * 60_000))
        );
        if (isWorkerActive) {
          const outboxId = 'out-' + uuidv4();
          const effectiveContent = (content || (attachmentName ? `[Tập tin] ${attachmentName}` : '')).trim();
          const msgId = 'msg-' + uuidv4();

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

          pool.query(`NOTIFY zalo_outbox_queue, '${outboxId}'`).catch(() => {});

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
    }
    if (!customer?.zalo_user_id) throw userError('Khách hàng chưa có mã Zalo.');

    const gap = priority === 'auto'
      ? [CONFIG.ZALO_AUTO_GAP_MIN_MS, CONFIG.ZALO_AUTO_GAP_MAX_MS]
      : [CONFIG.ZALO_MANUAL_GAP_MIN_MS, CONFIG.ZALO_MANUAL_GAP_MAX_MS];

    attachmentName = fixMojibakeFilename(attachmentName);
    const msgId = existingMessageId || ('msg-' + uuidv4());
    const effectiveContent = fixMojibakeFilename((content || (attachmentName ? `[Tập tin] ${attachmentName}` : '')).trim());
    const echoKey = `${conv.zalo_account_id}:${customer.zalo_user_id}:${effectiveContent}`;

    // Xử lý đính kèm thật: lọc chỉ giữ file cục bộ còn tồn tại, nếu không còn thì lấy từ attachmentUrl
    let tempFilePath = null;
    let tempDir = null;
    let effectiveAttachments = (Array.isArray(attachments) ? attachments : []).filter(
      p => typeof p === 'string' && p.trim() !== '' && fs.existsSync(p)
    );

    if (effectiveAttachments.length === 0 && attachmentUrl) {
      try {
        if (/^https?:\/\//i.test(attachmentUrl)) {
          // Tải từ URL về temp file với tên file sạch để khách Zalo nhận đúng tên tệp
          const cleanExt = path.extname(attachmentName || '') || path.extname(attachmentUrl.split('?')[0]) || (messageType === 'image' ? '.jpg' : '.pdf');
          const safeBase = (attachmentName ? path.basename(attachmentName, path.extname(attachmentName)) : 'Tai_lieu')
            .replace(/[\\/:*?"<>|]/g, '_')
            .trim() || 'Tai_lieu';
          tempDir = path.join(os.tmpdir(), `zalo_send_${Date.now()}_${uuidv4().slice(0, 6)}`);
          await fs.promises.mkdir(tempDir, { recursive: true });
          tempFilePath = path.join(tempDir, `${safeBase}${cleanExt}`);
          const fetchRes = await fetch(attachmentUrl, { signal: AbortSignal.timeout(25000) });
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

    const sendWithTimeout = (payloadObj, timeoutMs = 28000) => {
      let t;
      const tp = new Promise((_, rej) => {
        t = setTimeout(() => rej(new Error('Zalo upload/send timeout (28s)')), timeoutMs);
        if (t.unref) t.unref();
      });
      return Promise.race([
        entry.api.sendMessage(payloadObj, customer.zalo_user_id, customer.is_group ? ThreadType.Group : ThreadType.User),
        tp
      ]).finally(() => clearTimeout(t));
    };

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

        // Tin do Cloud Run đã lưu sẵn (qua outbox) thì ON CONFLICT DO NOTHING → tránh hiện tin trùng nhưng vẫn tự khôi phục nếu gửi lại
        await pool.query(`
          INSERT INTO zalo_messages (
            id, conversation_id, zalo_account_id, sender_type, sender_id, sender_name,
            content, message_type, attachment_url, attachment_name, attachment_size, is_synced,
            reply_to_id, reply_to_sender, reply_to_content, created_at
          ) VALUES ($1, $2, $3, 'staff', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
          ON CONFLICT (id) DO NOTHING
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
            return await sendWithTimeout(payload);
          } catch (sendErr) {
            if (payload.quote) {
              console.warn('[Zalo Send] Lỗi kèm quote, thử lại không quote:', sendErr?.message);
              delete payload.quote;
              return await sendWithTimeout(payload);
            }
            if (payload.attachments && attachmentUrl && /^https?:\/\//i.test(attachmentUrl)) {
              console.warn('[Zalo Send] Lỗi tải tệp đính kèm trực tiếp lên Zalo, chuyển sang gửi link tải tệp:', sendErr?.message);
              const fallbackText = `${content ? content + '\n' : ''}📎 Tệp đính kèm (${attachmentName || 'Tài liệu'}): ${attachmentUrl}`;
              return await sendWithTimeout({ msg: fallbackText }, 15000);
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
      }, gap, { priority });

      const zId = result?.message?.msgId || result?.attachment?.[0]?.msgId || result?.msgId || result?.data?.msgId;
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
      if (tempDir) {
        fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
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
