const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const pool = require('../../config/database');
const { initDatabase, db } = require('./db');
const { zaloService } = require('./zalo-service');
const { cronService } = require('./cron-service');

async function startWorker() {
  console.log('🚀 [SUNGO Zalo Worker] Đang khởi động tiến trình nền trên VPS...');

  // 1. Khởi tạo CSDL và bảng zalo_outbox
  try {
    await initDatabase();
    console.log('✅ [SUNGO Zalo Worker] Kết nối PostgreSQL Cloud SQL thành công');
  } catch (dbErr) {
    console.error('❌ [SUNGO Zalo Worker] Lỗi kết nối CSDL:', dbErr.message);
  }

  // 2. Khôi phục tất cả phiên đăng nhập Zalo 24/7
  try {
    await zaloService.restoreAll();
    console.log('✅ [SUNGO Zalo Worker] Đã khôi phục các phiên Zalo hoạt động 24/7');
  } catch (err) {
    console.error('⚠️ [SUNGO Zalo Worker] Lỗi khôi phục phiên Zalo:', err.message);
  }

  // 3. Kích hoạt bộ lập lịch nhắc nợ & đồng bộ
  try {
    cronService.start();
    console.log('⏰ [SUNGO Zalo Worker] Bộ lập lịch nhắc nợ tự động đã sẵn sàng');
  } catch (cronErr) {
    console.error('⚠️ [SUNGO Zalo Worker] Lỗi kích hoạt cron:', cronErr.message);
  }

  // 4. Lắng nghe và xử lý hàng đợi Outbox (Tin nhắn nhân viên gửi từ Cloud Run)
  startOutboxProcessor();

  // 5. Khởi động HTTP Health Check Server
  startHttpServer();
}

let isProcessingOutbox = false;

async function processOutboxQueue() {
  if (isProcessingOutbox) return;
  isProcessingOutbox = true;
  try {
    const { rows: pendingItems } = await pool.query(`
      SELECT * FROM zalo_outbox
      WHERE status = 'pending'
      ORDER BY created_at ASC
      LIMIT 10
    `);

    for (const item of pendingItems) {
      try {
        await pool.query('UPDATE zalo_outbox SET status = $1 WHERE id = $2', ['processing', item.id]);

        const res = await zaloService.sendMessage({
          conversationId: item.conversation_id,
          senderStaff: { id: item.sender_staff_id, name: item.sender_staff_name },
          content: item.content,
          messageType: item.message_type || 'text',
          attachmentUrl: item.attachment_url,
          attachmentName: item.attachment_name,
          attachmentSize: item.attachment_size
        });

        await pool.query(`
          UPDATE zalo_outbox
          SET status = 'sent', zalo_msg_id = $1, processed_at = NOW()
          WHERE id = $2
        `, [res?.id || null, item.id]);

        console.log(`✉️ [Outbox] Đã gửi thành công tin nhắn #${item.id} cho hội thoại ${item.conversation_id}`);
      } catch (sendErr) {
        console.error(`❌ [Outbox] Lỗi gửi tin nhắn #${item.id}:`, sendErr.message);
        await pool.query(`
          UPDATE zalo_outbox
          SET status = 'failed', error_message = $1, processed_at = NOW()
          WHERE id = $2
        `, [sendErr.message, item.id]);
      }
    }
  } catch (err) {
    console.error('[Outbox] Lỗi truy vấn outbox:', err.message);
  } finally {
    isProcessingOutbox = false;
  }
}

async function startOutboxProcessor() {
  // A. Lắng nghe tức thì qua PostgreSQL LISTEN/NOTIFY
  try {
    const listenerClient = await pool.connect();
    await listenerClient.query('LISTEN zalo_outbox_queue');
    listenerClient.on('notification', () => {
      processOutboxQueue();
    });
    listenerClient.on('error', (err) => {
      console.warn('[Outbox Listener] Lỗi kết nối LISTEN, tái kết nối...', err.message);
    });
    console.log('📡 [SUNGO Zalo Worker] Đã kích hoạt PostgreSQL LISTEN/NOTIFY cho hàng đợi Outbox');
  } catch (e) {
    console.warn('[Outbox Listener] Không thể mở kết nối LISTEN:', e.message);
  }

  // B. Quét định kỳ mỗi 1.5 giây để đảm bảo không sót tin (fail-safe polling)
  setInterval(() => {
    processOutboxQueue();
  }, 1500);
}

function startHttpServer() {
  const app = express();
  app.use(express.json());

  app.get('/health', async (req, res) => {
    const liveAccounts = [];
    for (const [id, val] of zaloService.live.entries()) {
      liveAccounts.push({ id, status: 'connected', ownId: val.ownId });
    }
    res.json({
      status: 'ok',
      service: 'sungo-zalo-worker',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      liveAccounts
    });
  });

  const PORT = process.env.PORT || 3300;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 [SUNGO Zalo Worker] Cổng kiểm tra Health Check: http://0.0.0.0:${PORT}/health`);
  });
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('🛑 [SUNGO Zalo Worker] Đang dừng tiến trình...');
  zaloService.shutdown();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('🛑 [SUNGO Zalo Worker] Đang dừng tiến trình...');
  zaloService.shutdown();
  process.exit(0);
});

startWorker();
