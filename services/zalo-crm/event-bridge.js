/**
 * Cầu nối sự kiện thời gian thực giữa Zalo Worker và máy chủ ERP Web (VPS 24/7).
 * - Worker đẩy sự kiện vào PostgreSQL NOTIFY `zalo_events`.
 * - Máy chủ Web nhận NOTIFY -> phát lại qua Socket.IO VÀ chuyển tiếp thông báo đẩy / chuông cuộc gọi Zalo CRM
 *   tới các thiết bị đang BẬT chế độ nhận thông báo Zalo CRM (không ảnh hưởng thiết bị đã TẮT để tránh trùng Zalo gốc).
 */
const pool = require('../../config/database');

const CHANNEL = 'zalo_events';
const MAX_PAYLOAD = 7000; // NOTIFY của PostgreSQL giới hạn ~8000 byte
const recentProcessedMsgIds = new Set();

function rememberProcessedMsg(id) {
  if (!id) return false;
  if (recentProcessedMsgIds.has(id)) return true;
  recentProcessedMsgIds.add(id);
  if (recentProcessedMsgIds.size > 400) {
    const oldest = recentProcessedMsgIds.values().next().value;
    recentProcessedMsgIds.delete(oldest);
  }
  return false;
}

function publish(rooms, event, payload) {
  let body = JSON.stringify({ rooms, event, payload });
  if (Buffer.byteLength(body) > MAX_PAYLOAD) {
    body = JSON.stringify({ rooms, event: 'zalo_refresh', payload: { source: event } });
  }
  pool.query('SELECT pg_notify($1, $2)', [CHANNEL, body]).catch(() => {});
}

function makeShimIo() {
  const chain = rooms => ({
    to: r => chain(rooms.concat(r)),
    emit: (event, payload) => publish(rooms, event, payload)
  });
  return {
    to: r => chain([r]),
    emit: (event, payload) => publish(['authenticated'], event, payload)
  };
}

async function dispatchZaloRealtimePushAndCall(rooms, event, payload) {
  try {
    if (event !== 'new_message' || !payload || !payload.message) return;

    const msg = payload.message;
    // Bỏ qua tin nhắn do chính nhân viên hoặc điện thoại chủ tài khoản gửi đi
    if (msg.sender_type === 'staff' || msg.sender_id === 'zalo-phone' || msg.message_type === 'call_log') {
      return;
    }
    // Bỏ qua tin nhắn cũ khi đồng bộ lịch sử (> 90 giây trước)
    if (msg.created_at) {
      const msgTs = new Date(msg.created_at).getTime();
      if (Number.isFinite(msgTs) && Math.abs(Date.now() - msgTs) > 90000) {
        return;
      }
    }
    if (rememberProcessedMsg(msg.id)) return;

    const staffIds = [...new Set(
      (Array.isArray(rooms) ? rooms : [])
        .filter(r => typeof r === 'string' && r.startsWith('staff:'))
        .map(r => parseInt(r.slice(6), 10))
        .filter(n => Number.isFinite(n) && n > 0)
    )];
    if (!staffIds.length) return;

    let customerName = msg.sender_name || 'Khách hàng Zalo';
    let customerAvatar = '';
    let accountName = '';
    try {
      if (payload.customerId) {
        const { rows } = await pool.query(`
          SELECT c.name AS customer_name, c.avatar AS customer_avatar, a.name AS account_name
          FROM zalo_customers c
          LEFT JOIN zalo_accounts a ON a.id = c.zalo_account_id
          WHERE c.id = $1
          LIMIT 1
        `, [payload.customerId]);
        if (rows.length) {
          customerName = rows[0].customer_name || customerName;
          customerAvatar = rows[0].customer_avatar || '';
          accountName = rows[0].account_name || '';
        }
      }
    } catch (_) {}

    const contentStr = String(msg.content || '').trim();
    const lowerContent = contentStr.toLowerCase();
    const isZaloCallEvent = contentStr.startsWith('📞')
      && !lowerContent.includes('kết thúc')
      && !lowerContent.includes('thời lượng');
    const isMissedZaloCall = isZaloCallEvent
      && (lowerContent.includes('nhỡ') || lowerContent.includes('missed') || lowerContent.includes('hủy'));

    const notificationService = require('../notification.service');
    const pushService = require('../push.service');
    const convParam = payload.conversationId ? encodeURIComponent(payload.conversationId) : '';
    const custParam = payload.customerId ? encodeURIComponent(payload.customerId) : '';
    const deepLinkUrl = `/dashboard.html#zalo-crm?conv_id=${convParam}&customer_id=${custParam}`;

    // LƯU Ý: Zalo (zca-js / Zalo Web) KHÔNG nhận được tín hiệu cuộc gọi VoIP theo thời gian thực.
    // "Bong bóng cuộc gọi" chỉ được Zalo ghi vào hội thoại SAU KHI cuộc gọi kết thúc / bị nhỡ,
    // nên tuyệt đối không đổ chuông giả (gây hiện cuộc gọi trễ sau khi đã nghe xong trên app Zalo).
    // Chỉ gửi thông báo nhật ký cuộc gọi bình thường.
    if (false && isZaloCallEvent && !isMissedZaloCall) {
      const callId = `zalo-${msg.id}`;
      // 1. Bắn tín hiệu cuộc gọi đến toàn cục qua SSE tới các tab/app đang mở
      notificationService.broadcastToUsers(staffIds, 'call_signal', {
        signal_type: 'ZALO_INCOMING_CALL',
        source: 'zalo_crm',
        call_id: callId,
        call_type: 'ZALO_CRM',
        caller: {
          id: payload.customerId,
          full_name: customerName,
          role: accountName ? `Khách gọi Zalo (${accountName})` : 'Khách hàng Zalo CRM',
          avatar_url: customerAvatar
        },
        conversation_id: payload.conversationId,
        customer_id: payload.customerId,
        zalo_account_name: accountName,
        body: contentStr,
        timestamp: Date.now()
      });

      // 2. Đánh thức điện thoại (chỉ gửi tới thiết bị đang BẬT zalo_push_enabled)
      pushService.sendPushToUsers(staffIds, {
        title: `📞 Khách gọi Zalo: ${customerName}`,
        body: accountName ? `[${accountName}] ${contentStr}` : contentStr,
        url: deepLinkUrl,
        tag: `wp-call-${callId}`,
        source: 'zalo_crm',
        signal_type: 'ZALO_INCOMING_CALL',
        is_call: true,
        call_id: callId,
        caller_id: payload.customerId || '',
        caller_name: customerName,
        caller_role: accountName ? `Zalo CRM • ${accountName}` : 'Khách hàng Zalo CRM',
        call_type: 'ZALO_CRM',
        conversation_id: payload.conversationId || ''
      }).catch(() => {});
      return;
    }

    // Tin nhắn khách hàng Zalo mới (hoặc báo cuộc gọi nhỡ)
    const previewBody = contentStr
      || (msg.attachment_name ? `[Tệp] ${msg.attachment_name}` : '[Tin nhắn hình ảnh / tệp đính kèm]');
    const notifTitle = contentStr.startsWith('📞')
      ? (accountName ? `📞 Cuộc gọi Zalo [${accountName}]: ${customerName}` : `📞 Cuộc gọi Zalo: ${customerName}`)
      : accountName
        ? `💬 Zalo [${accountName}]: ${customerName}`
        : `💬 Zalo: ${customerName}`;

    notificationService.broadcastToUsers(staffIds, 'zalo_crm_message', {
      source: 'zalo_crm',
      id: msg.id,
      title: notifTitle,
      body: previewBody.slice(0, 140),
      link: `#zalo-crm?conv_id=${convParam}&customer_id=${custParam}`,
      conversation_id: payload.conversationId,
      customer_id: payload.customerId,
      customer_name: customerName,
      account_name: accountName,
      created_at: msg.created_at || new Date().toISOString()
    });

    pushService.sendPushToUsers(staffIds, {
      title: notifTitle,
      body: previewBody.slice(0, 140),
      url: deepLinkUrl,
      tag: `zalo-conv-${payload.conversationId || 'msg'}`,
      source: 'zalo_crm',
      is_call: false,
      conversation_id: payload.conversationId || ''
    }).catch(() => {});
  } catch (err) {
    console.warn('[Zalo EventBridge] dispatchZaloRealtimePushAndCall warning:', err.message);
  }
}

function startReceiver(io) {
  let stopped = false;
  let attempt = 0;

  const connect = async () => {
    if (stopped) return;
    let client;
    let pingTimer;
    try {
      client = await pool.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      attempt = 0;
      client.on('notification', msg => {
        try {
          const { rooms, event, payload } = JSON.parse(msg.payload);
          if (!Array.isArray(rooms) || !event) return;
          let target = io.to(rooms[0]);
          for (const r of rooms.slice(1)) target = target.to(r);
          target.emit(event, payload);

          if (event === 'new_message') {
            dispatchZaloRealtimePushAndCall(rooms, event, payload);
          }
        } catch { /* bỏ qua gói lỗi */ }
      });
      let retrying = false;
      const retry = () => {
        if (retrying) return;
        retrying = true;
        if (pingTimer) clearInterval(pingTimer);
        try { client.release(true); } catch { /* ignore */ }
        client.removeAllListeners();
        setTimeout(connect, Math.min(10000, 1000 * 2 ** Math.min(attempt++, 3))).unref();
      };
      client.once('error', retry);
      client.once('end', retry);
      pingTimer = setInterval(() => {
        if (stopped) { clearInterval(pingTimer); return; }
        client.query('SELECT 1').catch(retry);
      }, 20000);
      pingTimer.unref();
    } catch {
      if (pingTimer) clearInterval(pingTimer);
      try { client?.release(true); } catch { /* ignore */ }
      setTimeout(connect, Math.min(10000, 1000 * 2 ** Math.min(attempt++, 3))).unref();
    }
  };
  connect();
  return () => { stopped = true; };
}

module.exports = { makeShimIo, startReceiver, dispatchZaloRealtimePushAndCall, CHANNEL };
