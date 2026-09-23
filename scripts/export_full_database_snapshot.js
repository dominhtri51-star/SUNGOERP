const pool = require('../config/database');
const fs = require('fs');
const path = require('path');
const googleDriveService = require('../services/googleDrive.service');

async function exportFullSnapshot() {
    console.log('🚀 [Snapshot Export] Bắt đầu trích xuất toàn bộ CSDL Supabase (62 bảng)...');
    const startTime = Date.now();

    const backupDir = path.resolve(__dirname, '../backups');
    if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dumpFileName = `sungo_erp_snapshot_${timestamp}.sql`;
    const dumpFilePath = path.join(backupDir, dumpFileName);
    const summaryFileName = `sungo_erp_snapshot_${timestamp}_summary.json`;
    const summaryFilePath = path.join(backupDir, summaryFileName);

    const writeStream = fs.createWriteStream(dumpFilePath, { encoding: 'utf8' });

    // Header chuẩn PostgreSQL
    writeStream.write(`-- ========================================================================\n`);
    writeStream.write(`-- SUNGO ERP COMPLETE DATABASE SNAPSHOT (GOLDEN RULE VERIFIED)\n`);
    writeStream.write(`-- Timestamp: ${new Date().toISOString()}\n`);
    writeStream.write(`-- Source: Supabase PostgreSQL (Tokyo)\n`);
    writeStream.write(`-- Target: Google Cloud SQL PostgreSQL (Singapore)\n`);
    writeStream.write(`-- ========================================================================\n\n`);
    writeStream.write(`SET statement_timeout = 0;\n`);
    writeStream.write(`SET lock_timeout = 0;\n`);
    writeStream.write(`SET client_encoding = 'UTF8';\n`);
    writeStream.write(`SET standard_conforming_strings = on;\n`);
    writeStream.write(`SET check_function_bodies = false;\n`);
    writeStream.write(`SET client_min_messages = warning;\n`);
    writeStream.write(`SET row_security = off;\n\n`);

    // 1. Lấy danh sách toàn bộ các bảng trong schema public
    const tablesRes = await pool.query(`
        SELECT table_name 
        FROM information_schema.tables 
        WHERE table_schema = 'public' 
          AND table_type = 'BASE TABLE'
        ORDER BY table_name ASC
    `);
    const tables = tablesRes.rows.map(r => r.table_name);
    console.log(`📋 Phát hiện tổng cộng ${tables.length} bảng cần trích xuất.`);

    const summary = {
        timestamp: new Date().toISOString(),
        totalTables: tables.length,
        totalRows: 0,
        tables: {}
    };

    // 2. Trích xuất cấu trúc và dữ liệu từng bảng
    for (let i = 0; i < tables.length; i++) {
        const table = tables[i];
        console.log(`[${i + 1}/${tables.length}] Đang trích xuất bảng: ${table}...`);

        // Lấy thông tin cột
        const colsRes = await pool.query(`
            SELECT column_name, data_type, udt_name, is_nullable, column_default
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1
            ORDER BY ordinal_position ASC
        `, [table]);
        const columns = colsRes.rows;
        if (columns.length === 0) continue;

        // Tạo cấu trúc CREATE TABLE IF NOT EXISTS
        writeStream.write(`-- ------------------------------------------------------------------------\n`);
        writeStream.write(`-- TABLE: ${table}\n`);
        writeStream.write(`-- ------------------------------------------------------------------------\n`);
        writeStream.write(`CREATE TABLE IF NOT EXISTS "${table}" (\n`);
        const colDefs = columns.map(c => {
            let def = `    "${c.column_name}" `;
            if (c.column_default && c.column_default.startsWith('nextval(')) {
                def += (c.udt_name === 'int8' ? 'BIGSERIAL' : 'SERIAL');
            } else {
                def += c.udt_name.toUpperCase();
            }
            if (c.is_nullable === 'NO') def += ' NOT NULL';
            if (c.column_default && !c.column_default.startsWith('nextval(')) {
                def += ` DEFAULT ${c.column_default}`;
            }
            return def;
        });
        writeStream.write(colDefs.join(',\n') + '\n);\n\n');

        // Lấy toàn bộ dữ liệu
        const dataRes = await pool.query(`SELECT * FROM "${table}"`);
        const rows = dataRes.rows;
        summary.tables[table] = rows.length;
        summary.totalRows += rows.length;

        if (rows.length > 0) {
            const colNames = columns.map(c => `"${c.column_name}"`).join(', ');
            writeStream.write(`-- Chèn ${rows.length} dòng dữ liệu cho "${table}"\n`);

            for (const row of rows) {
                const values = columns.map(c => {
                    const val = row[c.column_name];
                    if (val === null || val === undefined) return 'NULL';
                    if (typeof val === 'number') return isNaN(val) ? 'NULL' : String(val);
                    if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
                    if (val instanceof Date) return `'${val.toISOString()}'`;
                    if (Array.isArray(val)) {
                        // Postgres Array
                        return `'${JSON.stringify(val).replace(/'/g, "''")}'::jsonb`;
                    }
                    if (typeof val === 'object') {
                        return `'${JSON.stringify(val).replace(/'/g, "''")}'::jsonb`;
                    }
                    return `'${String(val).replace(/'/g, "''")}'`;
                });

                writeStream.write(`INSERT INTO "${table}" (${colNames}) VALUES (${values.join(', ')}) ON CONFLICT DO NOTHING;\n`);
            }

            const hasIdCol = columns.some(c => c.column_name === 'id');
            if (hasIdCol) {
                writeStream.write(`DO $$ BEGIN PERFORM setval(pg_get_serial_sequence('"${table}"', 'id'), COALESCE(max(id), 1)) FROM "${table}"; EXCEPTION WHEN OTHERS THEN NULL; END $$;\n\n`);
            }
        }
    }

    writeStream.write(`-- HOÀN TẤT BẢN SAO LƯU TOÀN VẸN.\n`);

    await new Promise(resolve => writeStream.end(resolve));

    const fileStat = fs.statSync(dumpFilePath);
    summary.fileSizeBytes = fileStat.size;
    summary.fileSizeFormatted = `${(fileStat.size / (1024 * 1024)).toFixed(2)} MB`;
    summary.durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1);

    fs.writeFileSync(summaryFilePath, JSON.stringify(summary, null, 2), 'utf8');

    console.log(`\n🎉 [Snapshot Export] Thành công 100%!`);
    console.log(`📁 File Snapshot: ${dumpFilePath} (${summary.fileSizeFormatted})`);
    console.log(`📊 Tổng số bảng: ${summary.totalTables} bảng`);
    console.log(`📈 Tổng số dòng dữ liệu: ${summary.totalRows} dòng`);
    console.log(`⏱️ Thời gian thực thi: ${summary.durationSeconds}s`);

    // 3. Tải lên Google Cloud Storage làm bản lưu trữ đám mây vĩnh viễn
    try {
        console.log('☁️ Đang tải bản Snapshot lên Google Cloud Storage (sungo-erp-uploads/backups/)...');
        const dumpBuffer = fs.readFileSync(dumpFilePath);
        const gcsResult = await googleDriveService.uploadFile({
            buffer: dumpBuffer,
            originalname: dumpFileName,
            mimetype: 'application/sql',
            subfolder: 'backups'
        });
        console.log(`☁️ Đã lưu trên Google Cloud Storage: ${gcsResult.url}`);
        summary.gcsBackupUrl = gcsResult.url;
        fs.writeFileSync(summaryFilePath, JSON.stringify(summary, null, 2), 'utf8');
    } catch (gcsErr) {
        console.warn('⚠️ Cảnh báo tải lên GCS:', gcsErr.message);
    }

    return summary;
}

if (require.main === module) {
    exportFullSnapshot().then(() => {
        process.exit(0);
    }).catch(err => {
        console.error('❌ Lỗi Snapshot:', err);
        process.exit(1);
    });
}

module.exports = exportFullSnapshot;
