const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const gdriveService = require('./googleDrive.service');
const { JWT_SECRET } = require('../middlewares/auth.middleware');

const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function fmtDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function fmtBytes(b) {
    const n = Number(b || 0);
    if (n <= 0) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), u.length - 1);
    return (n / Math.pow(1024, i)).toFixed(i >= 2 ? 1 : 0) + ' ' + u[i];
}

function extractRequestToken(req) {
    const auth = String(req.headers.authorization || '').trim();
    if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
    const cookie = String(req.headers.cookie || '');
    const m = cookie.match(/(?:^|;\s*)(?:sungo_token|token)=([^;]+)/);
    if (m) {
        try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; }
    }
    if (req.query && req.query.t) return String(req.query.t).trim();
    return '';
}

function verifyErpUser(req) {
    const tok = extractRequestToken(req);
    if (!tok) return null;
    try {
        const decoded = jwt.verify(tok, JWT_SECRET);
        return decoded && decoded.id ? decoded : null;
    } catch (_) {
        return null;
    }
}

async function loadMediaWithPrivacy(id) {
    const hq = pool && pool.hq ? pool.hq : pool;
    const r = await hq.query(
        `SELECT f.id, f.title, f.original_name, f.media_type, f.file_size, f.duration_seconds, f.width, f.height,
                f.product_sku, f.description, f.gcs_path, f.public_url, f.thumbnail_url, f.hls_url, f.transcode_status,
                f.folder_id, fld.name AS folder_name,
                CASE
                    WHEN f.folder_id IS NULL THEN TRUE
                    ELSE NOT EXISTS (
                        WITH RECURSIVE anc AS (
                            SELECT id, parent_id, is_public FROM media_library_folders WHERE id = f.folder_id
                            UNION ALL
                            SELECT p.id, p.parent_id, p.is_public FROM media_library_folders p JOIN anc a ON a.parent_id = p.id
                        )
                        SELECT 1 FROM anc WHERE COALESCE(is_public, TRUE) = FALSE
                    )
                END AS effective_is_public
         FROM media_library_files f
         LEFT JOIN media_library_folders fld ON fld.id = f.folder_id
         WHERE f.id = $1 AND f.status = 'ACTIVE'`,
        [id]
    );
    return r.rows[0] || null;
}

function renderPrivateLoginGateHtml(id, folderName) {
    return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Nội dung nội bộ — SUNGO ERP</title>
<meta name="robots" content="noindex,nofollow">
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;background:radial-gradient(circle at top,#1e293b,#090e1a 60%);color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;flex-direction:column}
  .gate{flex:1;display:flex;align-items:center;justify-content:center;padding:20px}
  .card{width:100%;max-width:410px;background:rgba(15,23,42,.92);border:1px solid rgba(255,255,255,.14);border-radius:24px;padding:28px 24px;box-shadow:0 24px 60px rgba(0,0,0,.55);text-align:center}
  .lock{width:62px;height:62px;border-radius:18px;margin:0 auto 14px;background:linear-gradient(135deg,#e11d48,#f97316);display:flex;align-items:center;justify-content:center;font-size:28px;box-shadow:0 10px 25px rgba(225,29,72,.35)}
  h1{margin:0 0 8px;font-size:19px;font-weight:900}
  p{margin:0 0 18px;font-size:13px;color:#94a3b8;line-height:1.5}
  .fld{display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(244,63,94,.16);color:#fda4af;font-size:11px;font-weight:800;margin-bottom:14px}
  form{text-align:left;display:flex;flex-direction:column;gap:10px}
  label{font-size:11px;font-weight:700;color:#cbd5e1;display:block;margin-bottom:4px}
  input{width:100%;padding:11px 13px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:#0f172a;color:#fff;font-size:14px;outline:none}
  input:focus{border-color:#f97316}
  .btn{width:100%;padding:12px;border-radius:12px;border:none;background:linear-gradient(135deg,#f97316,#e11d48);color:#fff;font-weight:800;font-size:14px;cursor:pointer;margin-top:4px}
  .btn:disabled{opacity:.6;cursor:wait}
  .err{display:none;background:rgba(244,63,94,.18);border:1px solid rgba(244,63,94,.4);color:#fecdd3;padding:9px 12px;border-radius:10px;font-size:12px;font-weight:700;margin-bottom:10px;text-align:left}
  .sub-link{display:inline-block;margin-top:14px;font-size:12px;color:#94a3b8;text-decoration:none}
  .sub-link:hover{color:#fff}
  #player-shell{display:none;flex-direction:column;min-height:100dvh}
  .hdr{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:rgba(9,14,26,.85);border-bottom:1px solid rgba(255,255,255,.1)}
  .stage{flex:1;display:flex;align-items:center;justify-content:center;padding:12px}
  .player-wrap{width:100%;max-width:960px;background:#000;border-radius:18px;overflow:hidden;border:1px solid rgba(255,255,255,.12)}
  video{width:100%;max-height:76dvh;display:block;background:#000;outline:none}
  .bar{max-width:960px;width:100%;margin:0 auto;padding:10px 16px 20px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
  .btn-sm{display:inline-flex;align-items:center;gap:6px;padding:8px 14px;border-radius:11px;font-size:12px;font-weight:800;text-decoration:none;border:none;cursor:pointer;background:linear-gradient(135deg,#059669,#10b981);color:#fff}
  select{background:#1e293b;color:#fff;border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:7px 10px;font-size:12px;font-weight:700}
</style>
</head>
<body>
  <div id="gate" class="gate">
    <div class="card">
      <div class="lock">🔒</div>
      <div class="fld">Thư mục Đóng (Nội bộ)${folderName ? ' • ' + escHtml(folderName) : ''}</div>
      <h1>Đăng nhập SUNGO ERP để xem</h1>
      <p>Video này nằm trong <b>thư mục nội bộ</b>. Vui lòng đăng nhập bằng tài khoản nhân viên SUNGO ERP để mở xem.</p>
      <div id="err" class="err"></div>
      <form id="login-form">
        <div>
          <label>Tên đăng nhập</label>
          <input id="u" type="text" autocomplete="username" placeholder="Nhập tài khoản ERP..." required>
        </div>
        <div>
          <label>Mật khẩu</label>
          <input id="p" type="password" autocomplete="current-password" placeholder="Nhập mật khẩu..." required>
        </div>
        <button id="submit-btn" type="submit" class="btn">Đăng nhập & Mở xem video</button>
      </form>
      <a class="sub-link" href="/dashboard.html#media-library">← Quay về Kho Media SUNGO ERP</a>
    </div>
  </div>

  <div id="player-shell">
    <header class="hdr">
      <div style="min-width:0">
        <div id="pv-title" style="font-weight:800;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div>
        <div style="font-size:11px;color:#fda4af;font-weight:700">🔒 Nội bộ SUNGO ERP • Đã xác thực đăng nhập</div>
      </div>
      <a id="pv-dl" class="btn-sm" href="#">⬇ Tải video</a>
    </header>
    <main class="stage"><div id="pv-wrap" class="player-wrap"></div></main>
    <footer class="bar">
      <div id="pv-desc" style="font-size:13px;color:#cbd5e1"></div>
      <div id="pv-ctrl" style="display:flex;align-items:center;gap:8px"></div>
    </footer>
  </div>

<script>
(function(){
  const FILE_ID = ${Number(id)};
  const gate = document.getElementById('gate');
  const shell = document.getElementById('player-shell');
  const errEl = document.getElementById('err');
  let hls = null;

  function showErr(msg){ errEl.textContent = msg; errEl.style.display = 'block'; }
  function getStoredToken(){
    let t = '';
    try { t = localStorage.getItem('sungo_token') || ''; } catch(_) {}
    if (!t) { try { t = (JSON.parse(localStorage.getItem('sungo_user') || '{}')).token || ''; } catch(_) {} }
    return t;
  }

  function loadHlsScript(cb){
    if (window.Hls) return cb(window.Hls);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js';
    s.onload = () => cb(window.Hls || null);
    s.onerror = () => cb(null);
    document.head.appendChild(s);
  }

  function unlockWithItem(item, token){
    gate.style.display = 'none';
    shell.style.display = 'flex';
    document.getElementById('pv-title').textContent = item.title || item.original_name || 'Video';
    document.getElementById('pv-desc').textContent = item.description || (item.product_sku ? ('Mã SP: ' + item.product_sku) : 'Video nội bộ SUNGO ERP');
    document.getElementById('pv-dl').href = '/v/' + FILE_ID + '/download?t=' + encodeURIComponent(token);

    const wrap = document.getElementById('pv-wrap');
    if (item.media_type !== 'VIDEO') {
      wrap.innerHTML = item.media_type === 'IMAGE'
        ? '<img src="' + item.public_url + '" style="max-width:100%;max-height:76dvh;display:block;margin:0 auto">'
        : '<div style="padding:36px;text-align:center"><p>' + (item.original_name || '') + '</p></div>';
      return;
    }
    wrap.innerHTML = '<video id="v" controls autoplay playsinline webkit-playsinline preload="auto"></video>';
    const v = document.getElementById('v');
    if (item.thumbnail_url) v.poster = item.thumbnail_url;
    const HLS_URL = item.has_hls ? item.hls_url : '';
    const ORIG_URL = item.public_url;

    function attach(mode, t){
      if (hls) { try { hls.destroy(); } catch(_){} hls = null; }
      if (mode !== 'orig' && HLS_URL) {
        const canNative = Boolean(v.canPlayType && v.canPlayType('application/vnd.apple.mpegurl'));
        const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
        if (canNative && isIOS) {
          v.src = mode === 'hd' ? HLS_URL.replace(/master\\.m3u8$/i, 'hd.m3u8') : (mode === 'sd' ? HLS_URL.replace(/master\\.m3u8$/i, 'sd.m3u8') : HLS_URL);
          if (t > 0) v.addEventListener('loadedmetadata', () => { try { v.currentTime = t; } catch(_){} }, { once: true });
          return;
        }
        loadHlsScript((HlsLib) => {
          if (HlsLib && HlsLib.isSupported()) {
            hls = new HlsLib({ enableWorker: true, maxBufferLength: 30, maxMaxBufferLength: 60, startLevel: -1 });
            hls.loadSource(HLS_URL);
            hls.attachMedia(v);
            hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
              if (mode === 'hd' && hls.levels.length) hls.currentLevel = hls.levels.length - 1;
              else if (mode === 'sd' && hls.levels.length) hls.currentLevel = 0;
              if (t > 0) { try { v.currentTime = t; } catch(_){} }
            });
          } else {
            v.src = canNative ? HLS_URL : ORIG_URL;
          }
        });
        return;
      }
      v.src = ORIG_URL;
      if (t > 0) v.addEventListener('loadedmetadata', () => { try { v.currentTime = t; } catch(_){} }, { once: true });
    }

    if (HLS_URL) {
      document.getElementById('pv-ctrl').innerHTML = '<span style="padding:5px 10px;border-radius:999px;background:rgba(16,185,129,.18);color:#6ee7b7;font-size:11px;font-weight:800">⚡ Phát mượt HD</span><select id="q"><option value="auto" selected>Tự động</option><option value="hd">720p HD</option><option value="sd">480p Nhanh</option><option value="orig">File gốc</option></select>';
      document.getElementById('q').addEventListener('change', (ev) => {
        const m = ev.target.value;
        if (hls && m !== 'orig') {
          if (m === 'auto') hls.currentLevel = -1;
          else if (m === 'hd' && hls.levels.length) hls.currentLevel = hls.levels.length - 1;
          else if (m === 'sd' && hls.levels.length) hls.currentLevel = 0;
          return;
        }
        attach(m, v.currentTime || 0);
      });
    }
    attach(HLS_URL ? 'auto' : 'orig', 0);
  }

  async function tryToken(token){
    if (!token) return false;
    try {
      const r = await fetch('/api/media-library/files/' + FILE_ID + '/watch-meta', {
        headers: { 'Authorization': 'Bearer ' + token }
      });
      if (!r.ok) return false;
      const j = await r.json();
      if (j && j.success && j.item) {
        unlockWithItem(j.item, token);
        return true;
      }
    } catch(_) {}
    return false;
  }

  // Nếu nhân viên đã đăng nhập sẵn SUNGO ERP trên trình duyệt này -> tự mở xem ngay!
  const existingTok = getStoredToken();
  if (existingTok) tryToken(existingTok);

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.style.display = 'none';
    const btn = document.getElementById('submit-btn');
    btn.disabled = true;
    btn.textContent = 'Đang đăng nhập...';
    try {
      const username = document.getElementById('u').value.trim();
      const password = document.getElementById('p').value;
      const res = await fetch('/api/users/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok || !data.token) {
        throw new Error(data.error || data.message || 'Sai tên đăng nhập hoặc mật khẩu');
      }
      try {
        localStorage.setItem('sungo_token', data.token);
        if (data.user) localStorage.setItem('sungo_user', JSON.stringify({ ...data.user, token: data.token }));
      } catch(_) {}
      const ok = await tryToken(data.token);
      if (!ok) throw new Error('Không tải được nội dung video sau khi đăng nhập');
    } catch (err) {
      showErr(err.message || 'Đăng nhập thất bại');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Đăng nhập & Mở xem video';
    }
  });
})();
</script>
</body>
</html>`;
}

async function renderWatchPage(req, res) {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(404).send('Không tìm thấy video.');
        }
        const item = await loadMediaWithPrivacy(id);
        if (!item) {
            return res.status(404).send('<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Không tìm thấy video - SUNGO</title></head><body style="font-family:system-ui;background:#090e1a;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:24px;"><div><h2 style="margin:0 0 8px">Video không tồn tại hoặc đã bị gỡ</h2><p style="color:#94a3b8;font-size:14px">Vui lòng liên hệ nhân viên SUNGO để nhận link mới.</p></div></body></html>');
        }

        const isPublic = item.effective_is_public !== false;
        const authedUser = isPublic ? null : verifyErpUser(req);
        if (!isPublic && !authedUser) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).send(renderPrivateLoginGateHtml(item.id, item.folder_name));
        }

        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
        const host = req.headers['x-forwarded-host'] || req.headers.host || 'app.sungo.vn';
        const pageUrl = `${proto}://${host}/v/${item.id}`;
        const downloadUrl = `/v/${item.id}/download`;
        const hasHls = Boolean(item.hls_url && item.transcode_status === 'READY');
        const durText = fmtDuration(item.duration_seconds);
        const sizeText = fmtBytes(item.file_size);
        const ogTitle = `${item.title || 'Video SUNGO'} — SUNGO Solar`;
        const ogDesc = [
            item.description || 'Video giới thiệu sản phẩm & giải pháp năng lượng mặt trời SUNGO',
            item.product_sku ? `Mã SP: ${item.product_sku}` : '',
            durText ? `Thời lượng ${durText}` : ''
        ].filter(Boolean).join(' • ');
        const ogImage = item.thumbnail_url || `${proto}://${host}/img/sungo-logo.png`;

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', isPublic ? 'public, max-age=120' : 'no-store');

        const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escHtml(ogTitle)}</title>
<meta name="description" content="${escHtml(ogDesc)}">
<meta property="og:type" content="video.other">
<meta property="og:site_name" content="SUNGO Solar">
<meta property="og:title" content="${escHtml(ogTitle)}">
<meta property="og:description" content="${escHtml(ogDesc)}">
<meta property="og:image" content="${escHtml(ogImage)}">
<meta property="og:url" content="${escHtml(pageUrl)}">
<meta name="twitter:card" content="summary_large_image">
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;background:radial-gradient(circle at top,#1e293b,#090e1a 60%);color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;flex-direction:column}
  .hdr{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:rgba(9,14,26,.82);backdrop-filter:blur(12px);border-bottom:1px solid rgba(255,255,255,.1)}
  .brand{display:flex;align-items:center;gap:10px;min-width:0}
  .logo{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,#f97316,#e11d48);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:15px;color:#fff;flex-shrink:0}
  .title{font-weight:800;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sub{font-size:12px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .stage{flex:1;display:flex;align-items:center;justify-content:center;padding:12px;position:relative}
  .player-wrap{width:100%;max-width:960px;background:#000;border-radius:18px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.6);border:1px solid rgba(255,255,255,.12);position:relative;display:flex;align-items:center;justify-content:center}
  video{width:100%;max-height:76dvh;display:block;background:#000;outline:none}
  .buf{position:absolute;inset:0;display:none;align-items:center;justify-content:center;pointer-events:none}
  .buf.show{display:flex}
  .buf span{background:rgba(0,0,0,.78);color:#fff;padding:8px 16px;border-radius:999px;font-size:13px;font-weight:700;border:1px solid rgba(255,255,255,.15)}
  .bar{max-width:960px;width:100%;margin:0 auto;padding:10px 16px 20px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
  .meta{font-size:13px;color:#cbd5e1;line-height:1.45}
  .actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .badge{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;background:rgba(16,185,129,.16);color:#6ee7b7;font-size:11px;font-weight:800}
  select{background:#1e293b;color:#fff;border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:7px 10px;font-size:12px;font-weight:700}
  .btn{display:inline-flex;align-items:center;gap:6px;padding:8px 14px;border-radius:11px;font-size:12px;font-weight:800;text-decoration:none;border:none;cursor:pointer}
  .btn-dl{background:linear-gradient(135deg,#059669,#10b981);color:#fff}
  .btn-cp{background:rgba(255,255,255,.1);color:#fff}
</style>
</head>
<body>
  <header class="hdr">
    <div class="brand">
      <div class="logo">S</div>
      <div style="min-width:0">
        <div class="title">${escHtml(item.title)}</div>
        <div class="sub">${isPublic ? 'SUNGO Solar' : '🔒 Nội bộ SUNGO ERP'}${durText ? ' • ' + escHtml(durText) : ''}${item.product_sku ? ' • Mã SP: ' + escHtml(item.product_sku) : ''}</div>
      </div>
    </div>
    <div class="actions">
      <a class="btn btn-dl" href="${escHtml(downloadUrl)}">⬇ Tải video${sizeText ? ' (' + escHtml(sizeText) + ')' : ''}</a>
    </div>
  </header>

  <main class="stage">
    <div class="player-wrap">
      ${item.media_type === 'VIDEO'
        ? `<video id="v" controls playsinline webkit-playsinline preload="auto" poster="${escHtml(item.thumbnail_url || '')}"></video><div id="buf" class="buf"><span>Đang tải bộ đệm...</span></div>`
        : (item.media_type === 'IMAGE'
            ? `<img src="${escHtml(item.public_url)}" style="max-width:100%;max-height:76dvh;object-fit:contain">`
            : `<div style="padding:40px;text-align:center"><p style="margin-bottom:14px">${escHtml(item.original_name)}</p><a class="btn btn-dl" href="${escHtml(downloadUrl)}">⬇ Tải file về máy</a></div>`)}
    </div>
  </main>

  <footer class="bar">
    <div class="meta">
      ${item.description ? `<div>${escHtml(item.description)}</div>` : '<div>Video chia sẻ từ hệ thống SUNGO Solar</div>'}
    </div>
    <div class="actions">
      ${hasHls ? `<span class="badge">⚡ Phát mượt HD</span>
      <select id="q">
        <option value="auto" selected>Tự động (Mượt nhất)</option>
        <option value="hd">720p HD</option>
        <option value="sd">480p Siêu nhanh</option>
        <option value="orig">File gốc</option>
      </select>` : ''}
      <button type="button" class="btn btn-cp" onclick="copyWatchUrl()">🔗 Copy link</button>
    </div>
  </footer>

<script>
(function(){
  const HLS_URL = ${JSON.stringify(hasHls ? item.hls_url : '')};
  const ORIG_URL = ${JSON.stringify(item.public_url || '')};
  const v = document.getElementById('v');
  const buf = document.getElementById('buf');
  const q = document.getElementById('q');
  let hls = null;

  window.copyWatchUrl = function(){
    const u = window.location.href;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(u).then(() => alert('Đã sao chép link xem video!')).catch(() => prompt('Link xem video:', u));
    } else {
      prompt('Link xem video:', u);
    }
  };

  if (!v) return;
  if (buf) {
    v.addEventListener('waiting', () => buf.classList.add('show'));
    v.addEventListener('playing', () => buf.classList.remove('show'));
    v.addEventListener('canplay', () => buf.classList.remove('show'));
    v.addEventListener('ended', () => buf.classList.remove('show'));
  }

  function loadHlsScript(cb){
    if (window.Hls) return cb(window.Hls);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js';
    s.onload = () => cb(window.Hls || null);
    s.onerror = () => cb(null);
    document.head.appendChild(s);
  }

  function attach(mode, resumeTime){
    if (hls) { try { hls.destroy(); } catch(_){} hls = null; }
    if (mode !== 'orig' && HLS_URL) {
      const canNative = Boolean(v.canPlayType && v.canPlayType('application/vnd.apple.mpegurl'));
      const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      if (canNative && isIOS) {
        v.src = mode === 'hd' ? HLS_URL.replace(/master\\.m3u8$/i, 'hd.m3u8') : (mode === 'sd' ? HLS_URL.replace(/master\\.m3u8$/i, 'sd.m3u8') : HLS_URL);
        if (resumeTime > 0) v.addEventListener('loadedmetadata', () => { try { v.currentTime = resumeTime; } catch(_){} }, { once: true });
        return;
      }
      loadHlsScript((HlsLib) => {
        if (HlsLib && HlsLib.isSupported()) {
          hls = new HlsLib({ enableWorker: true, maxBufferLength: 30, maxMaxBufferLength: 60, startLevel: -1 });
          hls.loadSource(HLS_URL);
          hls.attachMedia(v);
          hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
            if (mode === 'hd' && hls.levels.length) hls.currentLevel = hls.levels.length - 1;
            else if (mode === 'sd' && hls.levels.length) hls.currentLevel = 0;
            if (resumeTime > 0) { try { v.currentTime = resumeTime; } catch(_){} }
          });
          hls.on(HlsLib.Events.ERROR, (_, d) => {
            if (d && d.fatal) { try { hls.destroy(); } catch(_){} hls = null; v.src = ORIG_URL; }
          });
        } else {
          v.src = canNative ? HLS_URL : ORIG_URL;
        }
      });
      return;
    }
    v.src = ORIG_URL;
    if (resumeTime > 0) v.addEventListener('loadedmetadata', () => { try { v.currentTime = resumeTime; } catch(_){} }, { once: true });
  }

  if (q) {
    q.addEventListener('change', () => {
      const mode = q.value;
      if (hls && mode !== 'orig') {
        if (mode === 'auto') hls.currentLevel = -1;
        else if (mode === 'hd' && hls.levels.length) hls.currentLevel = hls.levels.length - 1;
        else if (mode === 'sd' && hls.levels.length) hls.currentLevel = 0;
        return;
      }
      attach(mode, v.currentTime || 0);
      v.play().catch(() => {});
    });
  }

  attach(HLS_URL ? 'auto' : 'orig', 0);
})();
</script>
</body>
</html>`;
        res.send(html);
    } catch (err) {
        console.error('[MediaWatchPage] render error:', err.message);
        res.status(500).send('Lỗi tải trang xem video.');
    }
}

async function redirectDownload(req, res) {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) return res.status(404).send('Not found');
        const item = await loadMediaWithPrivacy(id);
        if (!item) return res.status(404).send('Not found');

        const isPublic = item.effective_is_public !== false;
        if (!isPublic && !verifyErpUser(req)) {
            return res.status(403).send('Video thuộc thư mục Đóng (Nội bộ) — vui lòng đăng nhập SUNGO ERP để tải.');
        }

        const hq = pool && pool.hq ? pool.hq : pool;
        await hq.query(`UPDATE media_library_files SET download_count = COALESCE(download_count, 0) + 1 WHERE id = $1`, [id]).catch(() => {});

        let url = item.public_url;
        if (gdriveService.gcsBucket && item.gcs_path) {
            try {
                const rawName = String(item.original_name || 'sungo_video.mp4').replace(/["\\/\r\n]/g, '_');
                const asciiName = rawName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '_') || 'sungo_video.mp4';
                const [signed] = await gdriveService.gcsBucket.file(item.gcs_path).getSignedUrl({
                    version: 'v4',
                    action: 'read',
                    expires: Date.now() + 6 * 60 * 60 * 1000,
                    responseDisposition: `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(rawName)}`
                });
                url = signed;
            } catch (_) {}
        }
        return res.redirect(302, url);
    } catch (err) {
        res.status(500).send('Download error');
    }
}

module.exports = { renderWatchPage, redirectDownload };
