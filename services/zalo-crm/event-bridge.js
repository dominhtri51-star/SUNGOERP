/**
 * Cầu nối sự kiện thời gian thực giữa Worker (VPS) và máy chủ web (Cloud Run).
 * - Worker không có socket.io → dùng `makeShimIo()`: mọi io.to(room).emit(event, payload)
 *   được đẩy vào kênh PostgreSQL NOTIFY `zalo_events`.
 * - Máy chủ web gọi `startReceiver(io)`: nhận NOTIFY rồi phát lại cho trình duyệt đúng phòng.
 */
const pool = require('../../config/database');

const CHANNEL = 'zalo_events';
const MAX_PAYLOAD = 7000; // NOTIFY của PostgreSQL giới hạn ~8000 byte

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
        } catch { /* bỏ qua gói lỗi */ }
      });
      let retrying = false;
      const retry = () => {
        if (retrying) return;
        retrying = true;
        if (pingTimer) clearInterval(pingTimer);
        try { client.release(true); } catch { /* ignore */ }
        client.removeAllListeners();
        setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(attempt++, 4))).unref();
      };
      client.once('error', retry);
      client.once('end', retry);
      // Giữ kết nối TCP sống qua NAT (Cloud Run <-> VPS PostgreSQL)
      pingTimer = setInterval(() => {
        if (stopped) { clearInterval(pingTimer); return; }
        client.query('SELECT 1').catch(retry);
      }, 25000);
      pingTimer.unref();
    } catch {
      if (pingTimer) clearInterval(pingTimer);
      try { client?.release(true); } catch { /* ignore */ }
      setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(attempt++, 4))).unref();
    }
  };
  connect();
  return () => { stopped = true; };
}

module.exports = { makeShimIo, startReceiver, CHANNEL };
