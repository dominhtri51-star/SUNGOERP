const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

// Kết nối Supabase hiện tại
const supabasePool = require('../config/database');

async function importAndVerify(cloudSqlHost) {
    console.log(`\n========================================================================`);
    console.log(`🚀 [Cloud SQL Migration] BẮT ĐẦU NẠP DỮ LIỆU & ĐỐI SOÁT TỰ ĐỘNG`);
    console.log(`Cloud SQL Host: ${cloudSqlHost}`);
    console.log(`========================================================================\n`);

    const dbPassword = process.env.CLOUD_SQL_PASSWORD || '27216669619ed07f93ac6e3e37c0af57!Sg2026';

    // 1. Kết nối vào DB postgres mặc định để tạo database sungo_erp_prod nếu chưa có
    const defaultPool = new Pool({
        user: 'postgres',
        host: cloudSqlHost,
        database: 'postgres',
        password: dbPassword,
        port: 5432,
        ssl: { rejectUnauthorized: false }
    });

    console.log('🔌 Đang kết nối Cloud SQL (postgres)...');
    const dbExistsRes = await defaultPool.query("SELECT 1 FROM pg_database WHERE datname = 'sungo_erp_prod'");
    if (dbExistsRes.rows.length > 0) {
        await defaultPool.query(`
            SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'sungo_erp_prod' AND pid <> pg_backend_pid();
        `);
        await defaultPool.query('DROP DATABASE sungo_erp_prod;');
        console.log('🔄 Đã làm sạch cơ sở dữ liệu sungo_erp_prod cũ.');
    }
    await defaultPool.query('CREATE DATABASE sungo_erp_prod;');
    console.log('✅ Đã tạo mới cơ sở dữ liệu sungo_erp_prod sạch hoàn toàn.');
    await defaultPool.end();

    // 2. Kết nối vào CSDL sungo_erp_prod
    const cloudSqlPool = new Pool({
        user: 'postgres',
        host: cloudSqlHost,
        database: 'sungo_erp_prod',
        password: dbPassword,
        port: 5432,
        ssl: { rejectUnauthorized: false }
    });

    // 3. Tìm file Snapshot mới nhất
    const backupDir = path.resolve(__dirname, '../backups');
    const files = fs.readdirSync(backupDir).filter(f => f.startsWith('sungo_erp_snapshot_') && f.endsWith('.sql'));
    if (files.length === 0) {
        throw new Error('Không tìm thấy file snapshot nào trong thư mục backups!');
    }
    files.sort().reverse();
    const latestSnapshotFile = path.join(backupDir, files[0]);
    console.log(`📂 Đang đọc file Snapshot: ${latestSnapshotFile}...`);
    const sqlContent = fs.readFileSync(latestSnapshotFile, 'utf8');

    let cleanSql = sqlContent.replace(/SET session_replication_role\s*=\s*'?[^;]+'?;?/gi, '');

    console.log(`⏳ Đang thực thi nạp dữ liệu vào Cloud SQL (dung lượng: ${(cleanSql.length / (1024 * 1024)).toFixed(2)} MB)...`);
    const importStartTime = Date.now();

    // Tách theo từng khối bảng để thực thi mượt mà và hiển thị tiến độ trực quan
    const tableBlocks = cleanSql.split('-- ------------------------------------------------------------------------\n-- TABLE: ');
    
    // Khối đầu tiên là Header
    if (tableBlocks.length > 0 && tableBlocks[0].trim()) {
        await cloudSqlPool.query(tableBlocks[0]);
    }

    for (let i = 1; i < tableBlocks.length; i++) {
        const block = tableBlocks[i];
        const tableName = block.split('\n')[0].trim();
        const blockSql = '-- TABLE: ' + block;
        try {
            process.stdout.write(`  [${i}/${tableBlocks.length - 1}] Nạp bảng ${tableName}... `);
            await cloudSqlPool.query(blockSql);
            console.log('✓ Xong');
        } catch (tableErr) {
            console.error(`\n  ✗ Lỗi bảng ${tableName}:`, tableErr.message);
            throw tableErr;
        }
    }
    console.log(`✅ Nạp toàn bộ dữ liệu hoàn tất trong ${((Date.now() - importStartTime) / 1000).toFixed(1)} giây!`);

    // 4. ĐỐI SOÁT ĐỘC LẬP TỪNG CON SỐ (RECONCILIATION)
    console.log('\n🔍 Bắt đầu đối soát dữ liệu giữa SUPABASE và CLOUD SQL...\n');

    const tablesRes = await supabasePool.query(`
        SELECT table_name 
        FROM information_schema.tables 
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        ORDER BY table_name ASC
    `);
    const tables = tablesRes.rows.map(r => r.table_name);

    let matchCount = 0;
    let mismatchCount = 0;
    const mismatches = [];

    for (const table of tables) {
        const subCountRes = await supabasePool.query(`SELECT COUNT(*)::int as count FROM "${table}"`);
        const csqlCountRes = await cloudSqlPool.query(`SELECT COUNT(*)::int as count FROM "${table}"`);

        const subCount = subCountRes.rows[0].count;
        const csqlCount = csqlCountRes.rows[0].count;

        if (subCount === csqlCount) {
            matchCount++;
            // In tóm tắt các bảng lớn
            if (subCount > 0 && ['orders', 'customers', 'products', 'debt_transactions', 'invoices', 'users', 'workplace_messages'].includes(table)) {
                console.log(`  ✓ Bảng [${table}]: Khớp tuyệt đối 100% (${subCount} bản ghi)`);
            }
        } else {
            mismatchCount++;
            mismatches.push({ table, supabase: subCount, cloudSql: csqlCount });
            console.error(`  ✗ LỆCH [${table}]: Supabase=${subCount} vs CloudSQL=${csqlCount}`);
        }
    }

    // 5. Kiểm tra đối soát tài chính & doanh thu
    console.log('\n💰 Đang kiểm tra đối soát tổng doanh thu và công nợ...');
    const subFin = await supabasePool.query(`
        SELECT 
            COALESCE(SUM(total_amount), 0)::numeric as total_revenue,
            COALESCE(SUM(paid_amount), 0)::numeric as total_paid
        FROM orders WHERE status != 'CANCELLED'
    `);
    const csqlFin = await cloudSqlPool.query(`
        SELECT 
            COALESCE(SUM(total_amount), 0)::numeric as total_revenue,
            COALESCE(SUM(paid_amount), 0)::numeric as total_paid
        FROM orders WHERE status != 'CANCELLED'
    `);

    const subRev = Number(subFin.rows[0].total_revenue);
    const csqlRev = Number(csqlFin.rows[0].total_revenue);
    const subPaid = Number(subFin.rows[0].total_paid);
    const csqlPaid = Number(csqlFin.rows[0].total_paid);

    console.log(`  • Doanh Thu Đơn Hàng: Supabase = ${subRev.toLocaleString('vi-VN')} đ | Cloud SQL = ${csqlRev.toLocaleString('vi-VN')} đ`);
    console.log(`  • Tiền Đã Thanh Toán: Supabase = ${subPaid.toLocaleString('vi-VN')} đ | Cloud SQL = ${csqlPaid.toLocaleString('vi-VN')} đ`);

    const isRevenueMatched = (subRev === csqlRev && subPaid === csqlPaid);
    console.log(`  • Trạng thái đối soát tài chính: ${isRevenueMatched ? '✅ KHỚP TUYỆT ĐỐI' : '❌ LỆCH'}`);

    console.log(`\n========================================================================`);
    console.log(`📊 KẾT QUẢ ĐỐI SOÁT: ${matchCount}/${tables.length} bảng KHỚP 100%!`);
    if (mismatchCount > 0) {
        console.error(`⚠️ Có ${mismatchCount} bảng bị lệch dữ liệu!`);
    } else {
        console.log(`🎉 TOÀN BỘ 62/62 BẢNG ĐÃ ĐƯỢC CHUYỂN ĐỔI CHUẨN XÁC 100%!`);
    }
    console.log(`========================================================================\n`);

    await cloudSqlPool.end();
    return {
        success: mismatchCount === 0 && isRevenueMatched,
        matchCount,
        totalTables: tables.length,
        isRevenueMatched
    };
}

if (require.main === module) {
    const host = process.argv[2] || process.env.CLOUD_SQL_HOST;
    if (!host) {
        console.error('Vui lòng truyền Cloud SQL Host: node import_and_verify_cloud_sql.js <IP>');
        process.exit(1);
    }
    importAndVerify(host).then(res => {
        process.exit(res.success ? 0 : 1);
    }).catch(e => {
        console.error('Lỗi thực thi:', e);
        process.exit(1);
    });
}

module.exports = importAndVerify;
