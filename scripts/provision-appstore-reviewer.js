#!/usr/bin/env node
'use strict';

/**
 * Tạo hoặc khôi phục tài khoản nhân viên mẫu `apple_reviewer` phục vụ đội ngũ Apple App Review.
 * - Vai trò: SALES (kèm quyền truy cập POS, Kho xuất, Bảo hành, Báo giá BOQ, Cá nhân/Chấm công)
 * - KHÔNG dùng vai trò ADMIN gốc để Apple Reviewer test thành công tính năng Tự xóa / Vô hiệu hóa tài khoản (Guideline 5.1.1v).
 * - Không bao giờ lưu mật khẩu cứng trong mã nguồn: tự sinh mật khẩu ngẫu nhiên an toàn (hoặc nhận qua biến môi trường APPLE_REVIEWER_PASSWORD).
 */
try { require('dotenv').config(); } catch (_) {}
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../config/database');

async function main() {
  const username = (process.env.APPLE_REVIEWER_USERNAME || 'apple_reviewer').trim().toLowerCase();
  if (username === 'admin') {
    console.error('❌ Không được dùng tài khoản "admin" cho Apple Review (vì admin bị khóa tự xóa theo Guideline 5.1.1v).');
    process.exit(1);
  }

  const plainPassword = process.env.APPLE_REVIEWER_PASSWORD || ('Sungo@' + crypto.randomBytes(6).toString('base64url'));
  const passwordHash = await bcrypt.hash(plainPassword, 10);

  const reviewModules = [
    'workplace',
    'my-hub',
    'branch-pos',
    'sale-crm',
    'sale-orders',
    'order-history',
    'sale-boq',
    'boq-list',
    'inventory-dash',
    'warehouse-out',
    'warranty-list'
  ];

  const sql = `
    INSERT INTO users (emp_id, username, password, full_name, role, custom_modules, is_active, status)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, TRUE, 'ACTIVE')
    ON CONFLICT (username) DO UPDATE SET
      password = EXCLUDED.password,
      full_name = EXCLUDED.full_name,
      role = EXCLUDED.role,
      custom_modules = EXCLUDED.custom_modules,
      is_active = TRUE,
      status = 'ACTIVE',
      tokens_valid_after = NULL
    RETURNING id, username, role, status;
  `;

  try {
    const res = await pool.query(sql, [
      'NV-REVIEW',
      username,
      passwordHash,
      'Apple App Review Staff',
      'SALES',
      JSON.stringify(reviewModules)
    ]);
    const row = res.rows[0];
    console.log('====================================================');
    console.log('✅ ĐÃ CẤP / KHÔI PHỤC TÀI KHOẢN DEMO APPLE APP REVIEW');
    console.log('----------------------------------------------------');
    console.log('• Server Origin : https://app.sungo.vn');
    console.log('• Username      :', row.username);
    console.log('• Password      :', plainPassword);
    console.log('• Role          :', row.role, '(Hỗ trợ tự xóa 5.1.1v)');
    console.log('====================================================');
    console.log('👉 Hãy điền Username & Password này vào mục Sign-In Information trên App Store Connect.');
  } finally {
    try { await pool.end(); } catch (_) {}
  }
}

main().catch(err => {
  console.error('❌ Lỗi cấp tài khoản Apple Reviewer:', err.message);
  process.exit(1);
});
