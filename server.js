process.env.TZ = 'Asia/Ho_Chi_Minh';
try { require('dotenv').config(); } catch (e) {}
const express = require('express');
const fs = require('fs');
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { authMiddleware } = require('./middlewares/auth.middleware');

const app = express();
app.set('trust proxy', true);

// Tự động khởi tạo cấu trúc CSDL và tài khoản admin mặc định
try { require('./config/initDb')(); } catch (e) { console.error('InitDB Error:', e); }

// ==========================================
// THIẾT LẬP BẢO MẬT HTTP HEADERS (HELMET)
// ==========================================
app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    frameguard: { action: 'sameorigin' }
}));

// ==========================================
// CỔNG DỊCH VỤ CÔNG KHAI (BẢO HÀNH & KÝ HỢP ĐỒNG)
// ==========================================
app.get(['/warranty', '/baohanh', '/tra-cuu-bao-hanh', '/bao-hanh', '/warranty-portal'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'warranty.html'));
});
app.get(['/sign', '/ky-hop-dong'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'sign-contract.html'));
});

// ==========================================
// PHỤC VỤ CỔNG BÁN HÀNG THEO TÊN MIỀN RIÊNG (shop.sungo.vn / store.*)
// Giữ nguyên https://shop.sungo.vn/ trên thanh địa chỉ, không redirect sang app.sungo.vn
// Phải đặt TRƯỚC express.static để tránh bị index.html mặc định của ERP chặn lại
// ==========================================
app.use((req, res, next) => {
    const host = (req.headers['x-forwarded-host'] || req.headers.host || req.hostname || '').toLowerCase();
    if (host.startsWith('shop.') || host.startsWith('store.') || host.includes('shop.sungo.vn') || host.includes('store.sungo.vn')) {
        // Cho phép các request API, uploads, assets, css, js và file tĩnh có đuôi mở rộng đi tiếp
        if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/') || req.path.startsWith('/assets/') || req.path.startsWith('/css/') || req.path.startsWith('/js/') || req.path.includes('.')) {
            return next();
        }
        // Nếu vào /portal trên domain shop.sungo.vn thì chuyển về / để thanh địa chỉ luôn sạch gọn là https://shop.sungo.vn/
        if (req.path === '/portal' || req.path === '/portal/') {
            const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
            return res.redirect(302, `/${query}`);
        }
        // Phục vụ trực tiếp Cổng Đặt Hàng Portal ngay tại domain shop.sungo.vn (HTTP 200)
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        return res.sendFile(path.join(__dirname, 'public', 'portal.html'));
    }
    next();
});

// ==========================================
// GIỚI HẠN TẦN SUẤT ĐĂNG NHẬP (RATE LIMITING)
// ==========================================
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { success: false, error: '⚠️ Bạn đã thử đăng nhập quá nhiều lần! Vui lòng thử lại sau 15 phút.' },
    standardHeaders: true,
    legacyHeaders: false
});
app.use('/api/users/login', loginLimiter);

// ==========================================
// MỞ KHÓA DUNG LƯỢNG VÀ TÀI NGUYÊN TĨNH
// ==========================================
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
// Chặn mọi truy cập công khai tới thư mục sao lưu (kể cả file cũ còn sót trong public/uploads/backups)
app.use('/uploads/backups', (req, res) => res.status(404).end());
app.use(express.static('public', {
    etag: false,
    setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
}));

// Fallback cho /uploads/*: nếu không có trên container disk, chuyển hướng sang GCS
app.get('/uploads/*', (req, res) => {
    const relPath = req.params[0];
    // Không bao giờ phục vụ bản sao lưu CSDL qua đường dẫn công khai
    if (/^backups(\/|$)/i.test(String(relPath || '').replace(/^\/+/, ''))) {
        return res.status(404).end();
    }
    const localPath = path.join(__dirname, 'public/uploads', relPath);
    if (fs.existsSync(localPath)) {
        return res.sendFile(localPath);
    }
    return res.redirect(`https://storage.googleapis.com/sungo-erp-uploads/${relPath}`);
});

// ==========================================
// BẢO MẬT XÁC THỰC TRUNG TÂM (JWT AUTH)
// ==========================================
app.use('/api', authMiddleware);

// ==========================================
// CƠ CHẾ AUTO-ROUTER (TỰ ĐỘNG NẠP API)
// ==========================================
const apiDir = path.join(__dirname, 'api');
if (fs.existsSync(apiDir)) {
    fs.readdirSync(apiDir).forEach(file => {
        if (file.endsWith('.route.js')) {
            const moduleName = file.split('.')[0]; 
            app.use(`/api/${moduleName}`, require(`./api/${file}`));
            console.log(`🔌 Đã kết nối phân hệ API (Auto): /api/${moduleName}`);
        }
    });
}

// ==========================================
// KẾT NỐI API THỦ CÔNG (Nếu không dùng Auto)
// ==========================================
try { app.use('/api/attendance', require('./api/attendance.route')); } catch(e) {}
try { app.use('/api/om-schedules', require('./api/om.route')); } catch(e) {}
try { app.use('/api/crm', require('./api/customers.route')); } catch(e){}
try { app.use('/api/imports', require('./api/imports.route')); } catch(e){}
try { app.use('/api/vault', require('./api/vault.route')); } catch(e){}
try { app.use('/api/warehouse-kpi', require('./api/warehouse-kpi.route')); } catch(e) {}
try { app.use('/api/debt-book', require('./api/debt-book.route')); } catch(e) {}
try { app.use('/api/notifications', require('./api/notifications.route')); } catch(e) {}
try { app.use('/api/zalo', require('./api/zalo-crm.route')); } catch(e) {}

// ==========================================
// CỔNG DỊCH VỤ CÔNG KHAI (PORTAL ĐẶT HÀNG CHO APP.SUNGO.VN)
// ==========================================
app.get(['/portal', '/shop', '/store', '/dat-hang', '/san-pham', '/khach-hang'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'portal.html'));
});


// ==========================================
// CHỐNG SẬP GIAO DIỆN & TRÁNH LỒNG TRANG
// ==========================================
app.get('*', (req, res) => {
    if (req.originalUrl.startsWith('/modules/') || req.originalUrl.startsWith('/api/')) {
        return res.status(404).send('<div class="p-10 text-center text-red-500 font-bold text-xl bg-red-50 rounded-xl border-2 border-red-200 mt-10"><i class="fas fa-bug text-5xl mb-4"></i><br>LỖI 404: MODULE NÀY ĐÃ ĐƯỢC TÁCH RA THEO CHUẨN MỚI!<br><span class="text-sm text-slate-600 mt-2 block">Sếp đang bấm vào Nút Menu cũ do kẹt Cache trình duyệt.<br>Hãy bấm <b>Shift + F5</b> (hoặc Cmd + Shift + R) để tải Menu mới nhất!</span></div>');
    }
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ==========================================
// KHỞI TẠO HTTP SERVER VÀ SOCKET.IO
// ==========================================
const http = require('http');
const { Server: SocketIOServer } = require('socket.io');

const server = http.createServer(app);
const io = new SocketIOServer(server, {
    cors: { origin: '*' },
    maxHttpBufferSize: 1e5
});

// ==========================================
// KHỞI ĐỘNG PHÂN HỆ QUẢN LÝ ZALO CÁ NHÂN (ZALO CRM PRO)
// ==========================================
try {
    const { initDatabase: initZaloDb, db: zaloDb } = require('./services/zalo-crm/db');
    const { zaloService } = require('./services/zalo-crm/zalo-service');
    const { cronService } = require('./services/zalo-crm/cron-service');
    const { resolveSession: resolveZaloSession, canAccessCustomer: canAccessZaloCustomer, staffIdsForZalo } = require('./services/zalo-crm/auth-middleware');

    // Khởi tạo bảng PostgreSQL và đồng bộ dữ liệu nếu có
    initZaloDb().then(() => {
        // Tự động khôi phục các phiên Zalo đã lưu (kết nối nền, không block server)
        // ZALO_LISTENER=off hoặc chạy trên Cloud Run (process.env.K_SERVICE): Cloud Run chỉ làm giao diện web,
        // việc duy trì kết nối Zalo 24/7 và nghe/gửi do Worker (VPS) đảm nhiệm độc quyền
        const isCloudRun = !!process.env.K_SERVICE;
        const isWebOnly = process.env.ZALO_LISTENER === 'off' || isCloudRun;
        if (!isWebOnly) {
            zaloService.restoreAll().catch(err => console.error('[Zalo CRM] Lỗi khôi phục phiên:', err.message));
        } else {
            console.log('[Zalo CRM] Chế độ Web Server (Cloud Run / ZALO_LISTENER=off) – không giữ kết nối Zalo trên máy chủ web (nhường cho VPS Worker)');
        }
    }).catch(err => console.error('⚠️ [Zalo CRM] Khởi tạo CSDL thất bại:', err.message));

    zaloService.setSocketIO(io);
    cronService.setSocketIO(io);
    // Nhận sự kiện thời gian thực do Worker phát (tin nhắn mới, trạng thái tài khoản...) rồi chuyển cho trình duyệt
    try { require('./services/zalo-crm/event-bridge').startReceiver(io); } catch (e) { console.error('[Zalo CRM] event-bridge:', e.message); }

    // Socket.IO: Xác thực phiên đăng nhập (Hỗ trợ JWT SUNGO ERP)
    const onlineCount = new Map();
    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth?.token || socket.handshake.query?.token;
            const session = await resolveZaloSession(token);
            if (!session) return next(new Error('unauthorized'));
            socket.data.staff = { id: session.id, name: session.name, role: session.role };
            next();
        } catch (e) {
            next(new Error('unauthorized'));
        }
    });

    io.on('connection', socket => {
        const staff = socket.data.staff;
        socket.join(['authenticated', `role:${staff.role}`, `staff:${staff.id}`]);

        onlineCount.set(staff.id, (onlineCount.get(staff.id) || 0) + 1);

        // Chống dẫm chân hội thoại: chỉ báo cho những người có quyền xem khách này
        socket.on('staff_active_chat', async payload => {
            try {
                const convId = payload?.conversationId;
                if (typeof convId !== 'string' || convId.length > 64) return;
                const { rows: convRows } = await zaloDb.query('SELECT customer_id FROM zalo_conversations WHERE id = $1', [convId]);
                if (!convRows.length) return;
                const custId = convRows[0].customer_id;
                const hasAccess = await canAccessZaloCustomer(staff, custId);
                if (!hasAccess) return;
                const { rows: cRows } = await zaloDb.query('SELECT zalo_account_id FROM zalo_customers WHERE id = $1', [custId]);
                if (!cRows.length) return;
                let target = socket.to('role:admin');
                const targetIds = await staffIdsForZalo(cRows[0].zalo_account_id);
                for (const id of targetIds) target = target.to(`staff:${id}`);
                target.emit('staff_chat_collision', { staff: { id: staff.id, name: staff.name }, conversationId: convId });
            } catch (err) {
                console.warn('[Zalo CRM Socket] Collision check error:', err.message);
            }
        });

        socket.on('disconnect', () => {
            const n = (onlineCount.get(staff.id) || 1) - 1;
            if (n <= 0) {
                onlineCount.delete(staff.id);
            } else {
                onlineCount.set(staff.id, n);
            }
        });
    });

    cronService.start();

    // Hook ngắt kết nối an toàn khi tắt máy chủ
    process.on('SIGINT', () => { zaloService.shutdown(); process.exit(0); });
    process.on('SIGTERM', () => { zaloService.shutdown(); process.exit(0); });

    console.log('📱 Phân hệ Zalo CRM Pro đã sẵn sàng kết nối Socket.IO');
} catch (zaloErr) {
    console.error('⚠️ [Zalo CRM] Khởi động thất bại:', zaloErr.message);
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log('====================================');
    console.log(`🚀 HỆ THỐNG ERP LÕI ĐÃ KHỞI ĐỘNG (CỔNG ${PORT})`);
    console.log('====================================');
});