const express = require('express');
const pool = require('../../config/database');
const { initDatabase } = require('./db');
const { zaloService } = require('./zalo-service');
const { cronService } = require('./cron-service');
const { makeShimIo } = require('./event-bridge');

// Worker không có socket.io → mọi sự kiện đẩy qua PostgreSQL NOTIFY để máy chủ web phát lại cho trình duyệt
const shimIo = makeShimIo();
zaloService.isWorkerMode = true;
zaloService.setSocketIO(shimIo);
cronService.setSocketIO(shimIo);

async function startWorker() {
  console.log('🚀 [SUNGO Zalo Worker] Đang khởi động tiến trình nền...');

  try {
    await initDatabase();
    console.log('✅ [SUNGO Zalo Worker] Kết nối PostgreSQL thành công');
  } catch (dbErr) {
    // Không có CSDL thì worker vô dụng → thoát để trình giám sát (pm2/systemd/docker) tự khởi động lại
    console.error('❌ [SUNGO Zalo Worker] Lỗi kết nối CSDL:', dbErr.message);
    process.exit(1);
  }

  startHttpServer();
  startOutboxProcessor();

  try {
    await zaloService.restoreAll();
    console.log('✅ [SUNGO Zalo Worker] Đã khôi phục các phiên Zalo');
  } catch (err) {
    console.error('⚠️ [SUNGO Zalo Worker] Lỗi khôi phục phiên Zalo:', err.message);
  }

  try {
    cronService.start();
  } catch (cronErr) {
    console.error('⚠️ [SUNGO Zalo Worker] Lỗi kích hoạt cron:', cronErr.message);
  }

  // Nhận lại tài khoản chưa có ai giữ kết nối (vừa quét QR trên web, hoặc instance khác chết)
  setInterval(() => zaloService.adoptOrphans(), 30_000).unref();
}

/* ------------------------------ Hàng đợi Outbox ------------------------------ */
let isProcessingOutbox = false;

function notifyStaff(staffId, type, title, message) {
  if (staffId == null) return;
  try { shimIo.to(`staff:${staffId}`).emit('system_notification', { type, title, message }); } catch { /* ignore */ }
}

async function processOutboxQueue() {
  if (isProcessingOutbox) return;
  isProcessingOutbox = true;
  try {
    // Tin kẹt ở 'processing' quá 3 phút (worker chết giữa chừng): KHÔNG gửi lại để tránh khách nhận trùng, đánh dấu lỗi để nhân viên biết
    await pool.query(`
      UPDATE zalo_outbox
      SET status = 'failed', error_message = 'Worker dừng giữa chừng, không rõ tin đã gửi chưa. Hãy kiểm tra hội thoại trước khi gửi lại.', processed_at = NOW()
      WHERE status = 'processing' AND claimed_at < NOW() - INTERVAL '3 minutes'
    `);

    // Nhận việc nguyên tử: nhiều worker chạy song song cũng không lấy trùng
    const { rows } = await pool.query(`
      WITH c AS (
        SELECT id FROM zalo_outbox WHERE status = 'pending'
        ORDER BY created_at ASC LIMIT 10 FOR UPDATE SKIP LOCKED
      )
      UPDATE zalo_outbox o
      SET status = 'processing', claimed_at = NOW(), attempts = COALESCE(o.attempts, 0) + 1
      FROM c WHERE o.id = c.id
      RETURNING o.*
    `);
    rows.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    for (const item of rows) {
      if (item.message_type === 'recall') {
        try {
          await zaloService.executeZaloUndo(item.message_id);
          await pool.query(
            "UPDATE zalo_outbox SET status = 'sent', processed_at = NOW() WHERE id = $1",
            [item.id]
          );
        } catch (recallErr) {
          console.error(`❌ [Outbox] Lỗi thu hồi tin #${item.id}:`, recallErr.message);
          await pool.query(
            "UPDATE zalo_outbox SET status = 'failed', error_message = $1, processed_at = NOW() WHERE id = $2",
            [String(recallErr.message || 'Lỗi thu hồi không xác định').slice(0, 500), item.id]
          );
          notifyStaff(item.sender_staff_id, 'error', 'Thu hồi Zalo thất bại', String(recallErr.message || '').slice(0, 200));
        }
        continue;
      }

      try {
        const res = await zaloService.sendMessage({
          conversationId: item.conversation_id,
          senderStaff: { id: item.sender_staff_id, name: item.sender_staff_name },
          content: item.content,
          messageType: item.message_type || 'text',
          attachmentUrl: item.attachment_url,
          attachmentName: item.attachment_name,
          attachmentSize: item.attachment_size,
          existingMessageId: item.message_id || null
        });
        await pool.query(
          "UPDATE zalo_outbox SET status = 'sent', zalo_msg_id = $1, processed_at = NOW() WHERE id = $2",
          [res?.zalo_msg_id || null, item.id]
        );
      } catch (sendErr) {
        console.error(`❌ [Outbox] Lỗi gửi tin #${item.id}:`, sendErr.message);
        await pool.query(
          "UPDATE zalo_outbox SET status = 'failed', error_message = $1, processed_at = NOW() WHERE id = $2",
          [String(sendErr.message || 'Lỗi không xác định').slice(0, 500), item.id]
        );
        // Tin tạm đã hiện trên giao diện nhưng chưa gửi được → gỡ đi và báo cho người gửi
        if (item.message_id) {
          await pool.query('DELETE FROM zalo_messages WHERE id = $1', [item.message_id]).catch(() => {});
          try {
            shimIo.to('authenticated').emit('message_failed', { conversationId: item.conversation_id, messageId: item.message_id });
          } catch { /* ignore */ }
        }
        notifyStaff(item.sender_staff_id, 'error', 'Gửi Zalo thất bại', String(sendErr.message || '').slice(0, 200));
      }
    }
  } catch (err) {
    console.error('[Outbox] Lỗi xử lý hàng đợi:', err.message);
  } finally {
    isProcessingOutbox = false;
  }
}

let listenAttempt = 0;
async function listenOutbox() {
  let client;
  let pingTimer;
  try {
    client = await pool.connect();
    await client.query('LISTEN zalo_outbox_queue');
    await client.query('LISTEN zalo_account_attach');
    await client.query('LISTEN zalo_sync_history');
    listenAttempt = 0;
    client.on('notification', msg => {
      if (msg.channel === 'zalo_account_attach') {
        const accId = msg.payload;
        if (accId) {
          console.log(`📡 [Worker] Nhận tài khoản mới từ Web: ${accId}`);
          zaloService.restore(accId).catch(err => console.error('[Worker] restore error:', err.message));
        }
      } else if (msg.channel === 'zalo_sync_history') {
        (async () => {
          try {
            const payload = JSON.parse(msg.payload || '{}');
            const accountIds = Array.isArray(payload.accountIds) ? payload.accountIds : [];
            if (!accountIds.length) return;
            console.log(`🔄 [Worker] Bắt đầu đồng bộ dữ liệu cũ cho ${accountIds.length} tài khoản Zalo...`);
            const data = await zaloService.syncAccountsHistoryDirect(accountIds);
            if (payload.reqId) {
              await pool.query(
                "SELECT pg_notify('zalo_sync_done', $1)",
                [JSON.stringify({ reqId: payload.reqId, data })]
              ).catch(() => {});
            }
            if (payload.staffId) {
              notifyStaff(
                payload.staffId,
                'success',
                'Đồng bộ Zalo hoàn tất',
                `Đã đồng bộ +${data.totalFriendsSynced || 0} khách, +${data.totalGroupsSynced || 0} nhóm, +${data.totalMessagesSynced || 0} tin nhắn cũ.`
              );
            }
          } catch (syncErr) {
            console.error('[Worker] Lỗi đồng bộ dữ liệu cũ Zalo:', syncErr.message);
          }
        })();
      } else {
        processOutboxQueue();
      }
    });
    let reconnecting = false;
    const retry = () => {
      if (reconnecting) return;
      reconnecting = true;
      if (pingTimer) clearInterval(pingTimer);
      try { client.release(true); } catch { /* ignore */ }
      setTimeout(listenOutbox, Math.min(15_000, 1000 * 2 ** Math.min(listenAttempt++, 4))).unref();
    };
    client.once('error', retry);
    client.once('end', retry);
    pingTimer = setInterval(() => {
      client.query('SELECT 1').catch(retry);
    }, 25000);
    pingTimer.unref();
    console.log('📡 [SUNGO Zalo Worker] Đang lắng nghe hàng đợi Outbox, Phiên Zalo & Đồng bộ lịch sử (LISTEN/NOTIFY)');
  } catch (e) {
    if (pingTimer) clearInterval(pingTimer);
    try { client?.release(true); } catch { /* ignore */ }
    console.warn('[Outbox Listener] Không mở được LISTEN, thử lại:', e.message);
    setTimeout(listenOutbox, Math.min(15_000, 1000 * 2 ** Math.min(listenAttempt++, 4))).unref();
  }
}

function startOutboxProcessor() {
  listenOutbox();
  // Quét định kỳ làm phương án dự phòng khi mất NOTIFY
  setInterval(processOutboxQueue, 1500).unref();
}

/* ------------------------------ Health check & Local RPC ------------------------------ */
function startHttpServer() {
  const app = express();
  app.use(express.json());
  // Chỉ trả thông tin tối thiểu, không lộ ID tài khoản Zalo
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', uptime: Math.round(process.uptime()), liveAccounts: zaloService.live.size });
  });
  app.post('/sync-history', async (req, res) => {
    try {
      const accountIds = Array.isArray(req.body?.accountIds) ? req.body.accountIds : [];
      const data = await zaloService.syncAccountsHistoryDirect(accountIds);
      res.json({ ok: true, data });
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'Lỗi đồng bộ dữ liệu cũ' });
    }
  });
  const PORT = process.env.PORT || 3300;
  const HOST = process.env.WORKER_HOST || '127.0.0.1'; // mặc định chỉ lắng nghe cục bộ
  app.listen(PORT, HOST, () => console.log(`🌐 [SUNGO Zalo Worker] Health check: http://${HOST}:${PORT}/health`));
}

/* ------------------------------ Tắt an toàn ------------------------------ */
let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`🛑 [SUNGO Zalo Worker] Nhận ${sig}, đang dừng...`);
  try { zaloService.shutdown(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 1500).unref(); // chờ nhả khoá trong DB
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', e => console.error('[Worker] unhandledRejection:', e?.message || e));

startWorker();
