/**
 * SUNGO ERP – Cổng API Sản Phẩm Công Khai Bảo Mật cho vattusolar.com
 * URL: /api/vattusolar-gateway/*
 *
 * Bảo mật:
 *  - Chỉ cho phép truy vấn ĐỌC (GET)
 *  - Xác thực bằng API Key (X-VattuSolar-Key / Authorization: Bearer <key>)
 *  - Lọc Whitelist tuyệt đối (Không bao giờ lộ giá vốn import_price, giá sỉ price_2..6, tồn kho nội bộ)
 */
const { gatewayRouter } = require('./vattusolar-admin.route');
module.exports = gatewayRouter;
