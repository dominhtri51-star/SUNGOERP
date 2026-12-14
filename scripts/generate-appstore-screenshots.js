const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const outRoot = path.join(__dirname, '..', 'appstore-assets', 'screenshots');
const iphoneDir = path.join(outRoot, 'iphone-6.9');
const ipadDir = path.join(outRoot, 'ipad-13');

fs.mkdirSync(iphoneDir, { recursive: true });
fs.mkdirSync(ipadDir, { recursive: true });

function xmlEsc(s) {
  return String(s || '')
    .replace(/&(?!(amp|lt|gt|quot|apos|#\d+);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildIphoneFrame({ badge, headline1, headline2, subline, accentColor, screenContent }) {
  badge = xmlEsc(badge);
  headline1 = xmlEsc(headline1);
  headline2 = xmlEsc(headline2);
  subline = xmlEsc(subline);
  // Exact Apple iPhone 6.9" App Store Connect dimension: 1320 x 2868 px
  return `
<svg width="1320" height="2868" viewBox="0 0 1320 2868" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0b152b" />
      <stop offset="50%" stop-color="#080e1c" />
      <stop offset="100%" stop-color="#040710" />
    </linearGradient>
    <radialGradient id="orbA" cx="20%" cy="14%" r="48%">
      <stop offset="0%" stop-color="${accentColor}" stop-opacity="0.30" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="orbB" cx="84%" cy="55%" r="50%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="glassCard" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.15" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.08" />
    </linearGradient>
    <linearGradient id="glassRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="${accentColor}" stop-opacity="0.40" />
    </linearGradient>
    <linearGradient id="ctaGold" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#fde047" />
      <stop offset="50%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#d97706" />
    </linearGradient>
  </defs>

  <rect width="1320" height="2868" fill="url(#bg)" />
  <rect width="1320" height="2868" fill="url(#orbA)" />
  <rect width="1320" height="2868" fill="url(#orbB)" />

  <!-- Top Marketing Header -->
  <g transform="translate(660, 150)">
    <rect x="-240" y="-34" width="480" height="60" rx="30" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
    <text x="0" y="6" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="800" letter-spacing="4" text-anchor="middle" fill="#fde047">${badge}</text>
    <text x="0" y="106" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="66" font-weight="900" text-anchor="middle" fill="#ffffff">${headline1}</text>
    <text x="0" y="186" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="66" font-weight="900" text-anchor="middle" fill="#fbbf24">${headline2}</text>
    <text x="0" y="254" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="32" font-weight="600" text-anchor="middle" fill="#cbd5e1">${subline}</text>
  </g>

  <!-- Titanium iPhone Device Bezel -->
  <g transform="translate(116, 488)">
    <!-- Outer Titanium Rim -->
    <rect x="0" y="0" width="1088" height="2264" rx="146" fill="#1e293b" stroke="url(#glassRim)" stroke-width="6" />
    <rect x="20" y="20" width="1048" height="2224" rx="128" fill="#070b15" />

    <!-- iOS Status Bar & Dynamic Island -->
    <text x="98" y="88" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="30" font-weight="800" fill="#f8fafc">09:41</text>
    <rect x="384" y="48" width="320" height="58" rx="29" fill="#000000" stroke="#334155" stroke-width="1.5" />
    <circle cx="662" cy="77" r="11" fill="#0f172a" stroke="#1e3a8a" stroke-width="2" />
    <!-- Signal / Wi-Fi / Battery -->
    <rect x="928" y="64" width="64" height="28" rx="8" fill="none" stroke="#f8fafc" stroke-width="3" />
    <rect x="934" y="70" width="46" height="16" rx="4" fill="#34d399" />

    <!-- App UI Viewport -->
    <g transform="translate(48, 146)">
      ${screenContent}
    </g>

    <!-- iOS Home Indicator -->
    <rect x="374" y="2206" width="340" height="10" rx="5" fill="#cbd5e1" fill-opacity="0.55" />
  </g>
</svg>`;
}

function buildIpadFrame({ badge, headline, subline, accentColor, screenContent }) {
  badge = xmlEsc(badge);
  headline = xmlEsc(headline);
  subline = xmlEsc(subline);
  // Exact Apple iPad Pro 13" App Store Connect dimension: 2064 x 2752 px
  return `
<svg width="2064" height="2752" viewBox="0 0 2064 2752" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgPad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0b152b" />
      <stop offset="50%" stop-color="#070d1a" />
      <stop offset="100%" stop-color="#040710" />
    </linearGradient>
    <radialGradient id="padOrbA" cx="24%" cy="15%" r="48%">
      <stop offset="0%" stop-color="${accentColor}" stop-opacity="0.28" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="padOrbB" cx="82%" cy="62%" r="50%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.20" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="glassCard" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.15" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.08" />
    </linearGradient>
    <linearGradient id="glassRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.50" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="${accentColor}" stop-opacity="0.42" />
    </linearGradient>
    <linearGradient id="ctaGold" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#fde047" />
      <stop offset="50%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#d97706" />
    </linearGradient>
  </defs>

  <rect width="2064" height="2752" fill="url(#bgPad)" />
  <rect width="2064" height="2752" fill="url(#padOrbA)" />
  <rect width="2064" height="2752" fill="url(#padOrbB)" />

  <g transform="translate(1032, 138)">
    <rect x="-280" y="-36" width="560" height="62" rx="31" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
    <text x="0" y="5" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="800" letter-spacing="4" text-anchor="middle" fill="#fde047">${badge}</text>
    <text x="0" y="108" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="72" font-weight="900" text-anchor="middle" fill="#ffffff">${headline}</text>
    <text x="0" y="178" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="36" font-weight="600" text-anchor="middle" fill="#cbd5e1">${subline}</text>
  </g>

  <!-- iPad Pro M4 Bezel -->
  <g transform="translate(132, 396)">
    <rect x="0" y="0" width="1800" height="2248" rx="96" fill="#1e293b" stroke="url(#glassRim)" stroke-width="6" />
    <rect x="28" y="28" width="1744" height="2192" rx="74" fill="#070b15" />

    <!-- iPadOS Status Bar -->
    <text x="84" y="84" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="26" font-weight="700" fill="#cbd5e1">09:41  Th 2, 14 Thg 12</text>
    <text x="1595" y="84" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="26" font-weight="700" fill="#34d399">100%</text>

    <g transform="translate(64, 126)">
      ${screenContent}
    </g>

    <rect x="730" y="2194" width="340" height="9" rx="4.5" fill="#cbd5e1" fill-opacity="0.5" />
  </g>
</svg>`;
}

const iphoneScreens = [
  {
    file: '01-liquid-glass-faceid.png',
    badge: 'SUNGO ERP • LIQUID GLASS',
    headline1: 'Quản Trị Đa Chi Nhánh',
    headline2: 'Mở Khóa Nhanh Face ID',
    subline: 'Kết nối tức thời Hội sở, Gia Lai, BMT & hệ sinh thái SUNGO',
    accentColor: '#fbbf24',
    screenContent: `
      <!-- Top Liquid Glass Pills -->
      <rect x="0" y="10" width="210" height="58" rx="29" fill="#10b981" fill-opacity="0.18" stroke="#34d399" stroke-width="2" />
      <circle cx="34" cy="39" r="9" fill="#34d399" />
      <text x="58" y="48" font-family="-apple-system, sans-serif" font-size="26" font-weight="700" fill="#6ee7b7">Trực tuyến</text>

      <rect x="650" y="10" width="342" height="58" rx="29" fill="url(#glassCard)" stroke="#fbbf24" stroke-width="2" />
      <text x="821" y="48" font-family="-apple-system, sans-serif" font-size="25" font-weight="700" text-anchor="middle" fill="#fef08a">Quét Serial / QR</text>

      <!-- Brand Emblem -->
      <rect x="416" y="130" width="160" height="160" rx="44" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="3" />
      <circle cx="496" cy="186" r="28" fill="#fbbf24" />
      <polygon points="440,256 552,256 534,212 458,212" fill="#0284c7" stroke="#fde047" stroke-width="4" />
      <text x="496" y="362" font-family="-apple-system, sans-serif" font-size="60" font-weight="900" letter-spacing="4" text-anchor="middle" fill="#ffffff"><tspan fill="#fbbf24">SUNGO</tspan> ERP</text>
      <text x="496" y="412" font-family="-apple-system, sans-serif" font-size="28" font-weight="500" text-anchor="middle" fill="#94a3b8">Hệ thống Quản trị Năng lượng Thông minh</text>

      <!-- Liquid Glass Main Login Card -->
      <rect x="16" y="476" width="960" height="1340" rx="56" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="64" y="548" font-family="-apple-system, sans-serif" font-size="24" font-weight="800" letter-spacing="2" fill="#cbd5e1">ĐƠN VỊ LÀM VIỆC (WORKSPACE)</text>

      <!-- 3 Branch Chips -->
      <rect x="56" y="576" width="280" height="128" rx="28" fill="#fbbf24" fill-opacity="0.22" stroke="#fbbf24" stroke-width="2.5" />
      <text x="196" y="634" font-family="-apple-system, sans-serif" font-size="27" font-weight="800" text-anchor="middle" fill="#ffffff">SUNGO Tổng</text>
      <text x="196" y="674" font-family="-apple-system, sans-serif" font-size="22" font-weight="600" text-anchor="middle" fill="#fde047">app.sungo.vn</text>

      <rect x="356" y="576" width="280" height="128" rx="28" fill="#0f172a" fill-opacity="0.65" stroke="#334155" stroke-width="2" />
      <text x="496" y="634" font-family="-apple-system, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#cbd5e1">Gia Lai</text>
      <text x="496" y="674" font-family="-apple-system, sans-serif" font-size="22" font-weight="500" text-anchor="middle" fill="#94a3b8">gialai.sungo.vn</text>

      <rect x="656" y="576" width="280" height="128" rx="28" fill="#0f172a" fill-opacity="0.65" stroke="#334155" stroke-width="2" />
      <text x="796" y="634" font-family="-apple-system, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#cbd5e1">Buôn Ma Thuột</text>
      <text x="796" y="674" font-family="-apple-system, sans-serif" font-size="22" font-weight="500" text-anchor="middle" fill="#94a3b8">bmt.sungo.vn</text>

      <!-- Username & Password Fields -->
      <text x="64" y="786" font-family="-apple-system, sans-serif" font-size="24" font-weight="800" fill="#cbd5e1">TÊN ĐĂNG NHẬP</text>
      <rect x="56" y="810" width="880" height="106" rx="28" fill="#070c18" fill-opacity="0.72" stroke="#475569" stroke-width="2" />
      <text x="96" y="874" font-family="-apple-system, sans-serif" font-size="31" font-weight="700" fill="#f8fafc">giamdoc.kinhdoanh</text>

      <text x="64" y="984" font-family="-apple-system, sans-serif" font-size="24" font-weight="800" fill="#cbd5e1">MẬT KHẨU</text>
      <rect x="56" y="1008" width="880" height="106" rx="28" fill="#070c18" fill-opacity="0.72" stroke="#475569" stroke-width="2" />
      <text x="96" y="1074" font-family="-apple-system, sans-serif" font-size="34" font-weight="800" fill="#f8fafc">••••••••••••</text>

      <!-- Submit & FaceID Buttons -->
      <rect x="56" y="1186" width="880" height="114" rx="32" fill="url(#ctaGold)" />
      <text x="496" y="1254" font-family="-apple-system, sans-serif" font-size="30" font-weight="900" letter-spacing="2" text-anchor="middle" fill="#090e1a">ĐĂNG NHẬP HỆ THỐNG</text>

      <rect x="56" y="1336" width="880" height="112" rx="32" fill="#10b981" fill-opacity="0.18" stroke="#34d399" stroke-width="2.5" />
      <text x="496" y="1403" font-family="-apple-system, sans-serif" font-size="30" font-weight="800" text-anchor="middle" fill="#6ee7b7">Đăng nhập bằng Face ID (giamdoc.kinhdoanh)</text>

      <!-- iOS Native Face ID Translucent Glass Sheet -->
      <rect x="256" y="1508" width="480" height="252" rx="48" fill="#0f172a" fill-opacity="0.88" stroke="url(#glassRim)" stroke-width="2.5" />
      <rect x="446" y="1548" width="100" height="100" rx="26" fill="none" stroke="#34d399" stroke-width="6" />
      <circle cx="478" cy="1584" r="5" fill="#34d399" />
      <circle cx="514" cy="1584" r="5" fill="#34d399" />
      <path d="M 476 1618 Q 496 1634 516 1618" fill="none" stroke="#34d399" stroke-width="5" stroke-linecap="round" />
      <text x="496" y="1708" font-family="-apple-system, sans-serif" font-size="28" font-weight="700" text-anchor="middle" fill="#f8fafc">Face ID Đã Xác Thực</text>
    `
  },
  {
    file: '02-executive-dashboard.png',
    badge: 'REAL-TIME SOLAR ERP',
    headline1: 'Điều Hành Doanh Thu',
    headline2: 'Dòng Tiền & Tồn Kho Live',
    subline: 'Báo cáo lãi lỗ, công nợ, KPI phòng kinh doanh tức thời 24/7',
    accentColor: '#38bdf8',
    screenContent: `
      <!-- Top App Bar -->
      <rect x="0" y="0" width="992" height="114" rx="30" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="42" y="68" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#fbbf24">SUNGO <tspan fill="#ffffff">HỘI SỞ</tspan></text>
      <rect x="720" y="28" width="236" height="58" rx="29" fill="#0284c7" fill-opacity="0.32" stroke="#38bdf8" stroke-width="2" />
      <text x="838" y="66" font-family="-apple-system, sans-serif" font-size="24" font-weight="800" text-anchor="middle" fill="#bae6fd">Tháng 12/2026</text>

      <!-- 2x2 KPI Glass Cards -->
      <rect x="0" y="148" width="480" height="250" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="38" y="206" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">DOANH THU THÁNG</text>
      <text x="38" y="286" font-family="-apple-system, sans-serif" font-size="52" font-weight="900" fill="#fbbf24">4,86 Tỷ</text>
      <text x="38" y="348" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#34d399">+24,5% so với kỳ trước</text>

      <rect x="512" y="148" width="480" height="250" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="550" y="206" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">LỢI NHUẬN RÒNG</text>
      <text x="550" y="286" font-family="-apple-system, sans-serif" font-size="52" font-weight="900" fill="#34d399">842 Tr</text>
      <text x="550" y="348" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#bae6fd">Đã khấu trừ giá vốn FIFO</text>

      <rect x="0" y="426" width="480" height="250" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="38" y="484" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">TỒN KHO TOÀN HỆ THỐNG</text>
      <text x="38" y="564" font-family="-apple-system, sans-serif" font-size="52" font-weight="900" fill="#38bdf8">6,15 Tỷ</text>
      <text x="38" y="626" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#cbd5e1">3 Kho: Thủ Đức • Gia Lai • BMT</text>

      <rect x="512" y="426" width="480" height="250" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="550" y="484" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">ĐƠN HÀNG ĐANG GIAO</text>
      <text x="550" y="564" font-family="-apple-system, sans-serif" font-size="52" font-weight="900" fill="#ffffff">38 Đơn</text>
      <text x="550" y="626" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#fde047">100% đối soát Serial QR</text>

      <!-- Revenue Bar Chart Glass Card -->
      <rect x="0" y="712" width="992" height="580" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="46" y="782" font-family="-apple-system, sans-serif" font-size="30" font-weight="800" fill="#ffffff">Tăng Trưởng Doanh Số Theo Chi Nhánh</text>
      <rect x="86" y="1020" width="94" height="200" rx="18" fill="#0284c7" />
      <rect x="236" y="960" width="94" height="260" rx="18" fill="#0284c7" />
      <rect x="386" y="910" width="94" height="310" rx="18" fill="#38bdf8" />
      <rect x="536" y="870" width="94" height="350" rx="18" fill="#38bdf8" />
      <rect x="686" y="835" width="94" height="385" rx="18" fill="#fbbf24" />
      <rect x="836" y="795" width="94" height="425" rx="18" fill="url(#ctaGold)" />

      <!-- Live Stock List -->
      <rect x="0" y="1330" width="992" height="586" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="46" y="1402" font-family="-apple-system, sans-serif" font-size="30" font-weight="800" fill="#ffffff">Vật Tư Điện Mặt Trời Chủ Lực</text>

      <rect x="36" y="1440" width="920" height="126" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="72" y="1496" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#f8fafc">Biến tần Hybrid Deye 12kW 3 Pha</text>
      <text x="72" y="1538" font-family="-apple-system, sans-serif" font-size="23" font-weight="600" fill="#94a3b8">SKU: INV-DEYE-12K-SG04LP3 • Tồn sẵn: 46 máy</text>
      <text x="916" y="1514" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#34d399">Sẵn kho</text>

      <rect x="36" y="1590" width="920" height="126" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="72" y="1646" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#f8fafc">Tấm Pin Jinko Solar Tiger Neo 585W</text>
      <text x="72" y="1688" font-family="-apple-system, sans-serif" font-size="23" font-weight="600" fill="#94a3b8">SKU: PV-JINKO-585N • Tồn sẵn: 1.240 tấm</text>
      <text x="916" y="1664" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#34d399">Sẵn kho</text>

      <rect x="36" y="1740" width="920" height="126" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="72" y="1796" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#f8fafc">Pin Lưu Trữ Lithium LiFePO4 14.3kWh</text>
      <text x="72" y="1838" font-family="-apple-system, sans-serif" font-size="23" font-weight="600" fill="#94a3b8">SKU: BAT-LFP-51.2V280 • Tồn sẵn: 32 pack</text>
      <text x="916" y="1814" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#fbbf24">Luân chuyển</text>
    `
  },
  {
    file: '03-native-qr-warehouse.png',
    badge: 'AVFOUNDATION CAMERA',
    headline1: 'Quét Serial & Mã QR',
    headline2: 'Xuất Kho & Bảo Hành 1 Chạm',
    subline: 'Nhận diện siêu tốc Barcode 1D/2D tấm pin, biến tần ngay tại kho',
    accentColor: '#10b981',
    screenContent: `
      <!-- Liquid Glass Native Scanner Top Bar -->
      <rect x="0" y="14" width="186" height="72" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="93" y="60" font-family="-apple-system, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#ffffff">✕  Đóng</text>

      <rect x="256" y="14" width="480" height="72" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="496" y="60" font-family="-apple-system, sans-serif" font-size="26" font-weight="800" text-anchor="middle" fill="#f8fafc">Quét QR / Serial Thiết Bị</text>

      <rect x="806" y="14" width="186" height="72" rx="36" fill="url(#glassCard)" stroke="#fbbf24" stroke-width="2" />
      <text x="899" y="60" font-family="-apple-system, sans-serif" font-size="27" font-weight="800" text-anchor="middle" fill="#fbbf24">⚡ Flash</text>

      <!-- Camera Viewport Frame -->
      <rect x="146" y="230" width="700" height="700" rx="68" fill="#ffffff" fill-opacity="0.04" stroke="#ffffff" stroke-opacity="0.28" stroke-width="3" />
      <!-- Gold Corner Brackets -->
      <path d="M 186 330 L 186 270 L 246 270" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />
      <path d="M 806 330 L 806 270 L 746 270" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />
      <path d="M 186 830 L 186 890 L 246 890" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />
      <path d="M 806 830 L 806 890 L 746 890" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />

      <!-- Simulated Inverter Serial Sticker inside Viewfinder -->
      <rect x="236" y="420" width="520" height="320" rx="28" fill="#f8fafc" />
      <text x="496" y="484" font-family="-apple-system, sans-serif" font-size="26" font-weight="900" text-anchor="middle" fill="#0f172a">SUNGO SOLAR INVERTER</text>
      <!-- Barcode stripes -->
      <g fill="#0f172a" transform="translate(286, 515)">
        <rect x="0" y="0" width="10" height="115" /><rect x="18" y="0" width="5" height="115" /><rect x="32" y="0" width="14" height="115" />
        <rect x="56" y="0" width="6" height="115" /><rect x="72" y="0" width="12" height="115" /><rect x="94" y="0" width="6" height="115" />
        <rect x="110" y="0" width="16" height="115" /><rect x="136" y="0" width="6" height="115" /><rect x="152" y="0" width="10" height="115" />
        <rect x="172" y="0" width="14" height="115" /><rect x="196" y="0" width="6" height="115" /><rect x="212" y="0" width="12" height="115" />
        <rect x="234" y="0" width="8" height="115" /><rect x="252" y="0" width="16" height="115" /><rect x="278" y="0" width="6" height="115" />
        <rect x="294" y="0" width="12" height="115" /><rect x="316" y="0" width="8" height="115" /><rect x="334" y="0" width="14" height="115" />
        <rect x="358" y="0" width="6" height="115" /><rect x="374" y="0" width="12" height="115" /><rect x="396" y="0" width="16" height="115" />
      </g>
      <text x="496" y="688" font-family="monospace" font-size="30" font-weight="900" text-anchor="middle" fill="#0f172a">SN: SG26-DEYE12K-889241</text>

      <!-- Laser Scan Line -->
      <line x1="186" y1="575" x2="806" y2="575" stroke="#34d399" stroke-width="5" />

      <!-- Liquid Glass Detected Result Sheet -->
      <rect x="16" y="1020" width="960" height="880" rx="52" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <rect x="56" y="1072" width="350" height="58" rx="29" fill="#10b981" fill-opacity="0.22" stroke="#34d399" stroke-width="2" />
      <text x="231" y="1110" font-family="-apple-system, sans-serif" font-size="24" font-weight="800" text-anchor="middle" fill="#6ee7b7">✓ ĐÃ KHỚP SERIAL KHO</text>

      <text x="56" y="1202" font-family="-apple-system, sans-serif" font-size="38" font-weight="900" fill="#ffffff">Lệnh Xuất Kho #PXK-2026-1084</text>
      <text x="56" y="1256" font-family="-apple-system, sans-serif" font-size="27" font-weight="600" fill="#cbd5e1">Kho xuất: Kho Tổng Thủ Đức → Đại lý Điện Mặt Trời Gia Lai</text>

      <rect x="56" y="1306" width="880" height="220" rx="32" fill="#070c18" fill-opacity="0.72" stroke="#fbbf24" stroke-width="2" />
      <text x="92" y="1368" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#fde047">Biến tần Hybrid Deye 12kW 3 Pha Áp Thấp</text>
      <text x="92" y="1422" font-family="monospace" font-size="30" font-weight="800" fill="#34d399">Serial: SG26-DEYE12K-889241</text>
      <text x="92" y="1478" font-family="-apple-system, sans-serif" font-size="25" font-weight="600" fill="#94a3b8">Kích hoạt bảo hành tự động: 60 Tháng chính hãng</text>

      <rect x="56" y="1590" width="880" height="118" rx="32" fill="url(#ctaGold)" />
      <text x="496" y="1660" font-family="-apple-system, sans-serif" font-size="31" font-weight="900" text-anchor="middle" fill="#090e1a">XÁC NHẬN XUẤT KHO &amp; IN TEM AIRPRINT</text>
    `
  },
  {
    file: '04-boq-airprint-gps.png',
    badge: 'BOQ • QUICKLOOK PDF • GPS',
    headline1: 'Báo Giá Điện Mặt Trời',
    headline2: 'In AirPrint & Chấm Công GPS',
    subline: 'Lập cấu hình Ongrid/Hybrid, xuất PDF sắc nét & chấm công công trình',
    accentColor: '#f59e0b',
    screenContent: `
      <!-- BOQ Quote Glass Preview -->
      <rect x="0" y="10" width="992" height="1110" rx="46" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="48" y="84" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#fbbf24">BÁO GIÁ HỆ HYBRID 15kWp + LƯU TRỮ</text>
      <text x="48" y="132" font-family="-apple-system, sans-serif" font-size="25" font-weight="600" fill="#cbd5e1">Mã BOQ: #BOQ-HYB-2026-092 • Khách hàng: Nhà máy Cà Phê BMT</text>

      <rect x="44" y="178" width="904" height="132" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="80" y="234" font-family="-apple-system, sans-serif" font-size="27" font-weight="800" fill="#ffffff">26 × Tấm Pin Jinko Tiger Neo N-Type 585W</text>
      <text x="80" y="278" font-family="-apple-system, sans-serif" font-size="24" font-weight="600" fill="#94a3b8">Hiệu suất 22.65% • Bảo hành vật lý 12 năm, hiệu suất 30 năm</text>

      <rect x="44" y="332" width="904" height="132" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="80" y="388" font-family="-apple-system, sans-serif" font-size="27" font-weight="800" fill="#ffffff">01 × Biến Tần Hybrid Deye 15kW + 02 Pack Pin 14.3kWh</text>
      <text x="80" y="432" font-family="-apple-system, sans-serif" font-size="24" font-weight="600" fill="#94a3b8">Chuyển mạch UPS &lt; 4ms • Giám sát sản lượng thông minh</text>

      <rect x="44" y="486" width="904" height="132" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="80" y="542" font-family="-apple-system, sans-serif" font-size="27" font-weight="800" fill="#ffffff">01 × Trọn Gói Tủ Điện Bảo Vệ, Khung Nhôm &amp; Thi Công</text>
      <text x="80" y="586" font-family="-apple-system, sans-serif" font-size="24" font-weight="600" fill="#94a3b8">Nghiệm thu tiêu chuẩn kỹ thuật SUNGO Solar</text>

      <rect x="44" y="656" width="904" height="168" rx="30" fill="#fbbf24" fill-opacity="0.16" stroke="#fbbf24" stroke-width="2" />
      <text x="84" y="724" font-family="-apple-system, sans-serif" font-size="26" font-weight="700" fill="#fde047">TỔNG GIÁ TRỊ TRỌN GÓI (ĐÃ GỒM VAT)</text>
      <text x="84" y="790" font-family="-apple-system, sans-serif" font-size="50" font-weight="900" fill="#ffffff">218.500.000 VNĐ</text>

      <rect x="44" y="866" width="436" height="114" rx="28" fill="url(#ctaGold)" />
      <text x="262" y="934" font-family="-apple-system, sans-serif" font-size="28" font-weight="900" text-anchor="middle" fill="#090e1a">Xem PDF QuickLook</text>

      <rect x="512" y="866" width="436" height="114" rx="28" fill="#0284c7" stroke="#7dd3fc" stroke-width="2" />
      <text x="730" y="934" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="middle" fill="#ffffff">In AirPrint / Gửi Zalo</text>

      <!-- GPS Attendance Check-in Card -->
      <rect x="0" y="1166" width="992" height="730" rx="46" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="48" y="1244" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#34d399">● Chấm Công GPS Văn Phòng &amp; Công Trình</text>
      <text x="48" y="1298" font-family="-apple-system, sans-serif" font-size="26" font-weight="600" fill="#cbd5e1">Xác thực tọa độ thực tế tại thời điểm bấm Chấm công</text>

      <rect x="44" y="1348" width="904" height="236" rx="32" fill="#070c18" fill-opacity="0.70" stroke="#34d399" stroke-width="2" />
      <text x="84" y="1416" font-family="-apple-system, sans-serif" font-size="29" font-weight="800" fill="#ffffff">Trụ sở SUNGO — TP. Thủ Đức, TP.HCM</text>
      <text x="84" y="1470" font-family="-apple-system, sans-serif" font-size="25" font-weight="600" fill="#6ee7b7">Khoảng cách tâm chuẩn: 12m (Hợp lệ) • Ca Sáng 08:00</text>
      <text x="84" y="1526" font-family="-apple-system, sans-serif" font-size="24" font-weight="500" fill="#94a3b8">Tự động tính công, phụ cấp công trình &amp; bảng lương HR</text>

      <rect x="44" y="1632" width="904" height="118" rx="32" fill="#10b981" stroke="#6ee7b7" stroke-width="2" />
      <text x="496" y="1702" font-family="-apple-system, sans-serif" font-size="31" font-weight="900" text-anchor="middle" fill="#052e16">✓ ĐÃ GHI NHẬN CHẤM CÔNG VÀO CA</text>
    `
  }
];

const ipadScreens = [
  {
    file: '01-ipad-command-center.png',
    badge: 'SUNGO ERP FOR IPADOS • LIQUID GLASS',
    headline: 'Trung Tâm Điều Hành Tập Đoàn Đa Chi Nhánh',
    subline: 'Không gian rộng rãi cho Ban Giám Đốc, Kế Toán Trưởng & Điều Phối Kho Vận',
    accentColor: '#fbbf24',
    screenContent: `
      <!-- Left Sidebar + Main Dashboard Split on iPad -->
      <rect x="0" y="0" width="380" height="2020" rx="38" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="38" y="76" font-family="-apple-system, sans-serif" font-size="38" font-weight="900" fill="#fbbf24">SUNGO <tspan fill="#ffffff">ERP</tspan></text>
      <rect x="22" y="118" width="336" height="68" rx="22" fill="#fbbf24" fill-opacity="0.22" stroke="#fbbf24" stroke-width="2" />
      <text x="44" y="161" font-family="-apple-system, sans-serif" font-size="22" font-weight="800" fill="#ffffff">●  Tổng Quan Điều Hành</text>
      <text x="44" y="246" font-family="-apple-system, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Bán Hàng POS Chi Nhánh</text>
      <text x="44" y="322" font-family="-apple-system, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Báo Giá Kỹ Thuật BOQ</text>
      <text x="44" y="398" font-family="-apple-system, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Xuất Nhập Kho &amp; Serial</text>
      <text x="44" y="474" font-family="-apple-system, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Kế Toán Thuế &amp; Công Nợ</text>
      <text x="44" y="550" font-family="-apple-system, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Bảo Hành Điện Tử</text>
      <text x="44" y="626" font-family="-apple-system, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Nhân Sự, KPI &amp; Lương</text>

      <!-- Main iPad Canvas -->
      <g transform="translate(416, 0)">
        <rect x="0" y="0" width="1200" height="114" rx="32" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="42" y="70" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#ffffff">Holding Hub • Hợp Nhất Hội Sở + Gia Lai + BMT</text>

        <rect x="0" y="148" width="380" height="250" rx="34" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="34" y="206" font-family="-apple-system, sans-serif" font-size="23" font-weight="700" fill="#94a3b8">DOANH THU HỢP NHẤT</text>
        <text x="34" y="294" font-family="-apple-system, sans-serif" font-size="56" font-weight="900" fill="#fbbf24">12,48 Tỷ</text>
        <text x="34" y="352" font-family="-apple-system, sans-serif" font-size="23" font-weight="700" fill="#34d399">+31,2% Tăng trưởng Quý 4</text>

        <rect x="410" y="148" width="380" height="250" rx="34" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="444" y="206" font-family="-apple-system, sans-serif" font-size="23" font-weight="700" fill="#94a3b8">GIÁ TRỊ TỒN KHO FIFO</text>
        <text x="444" y="294" font-family="-apple-system, sans-serif" font-size="56" font-weight="900" fill="#38bdf8">6,15 Tỷ</text>
        <text x="444" y="352" font-family="-apple-system, sans-serif" font-size="23" font-weight="700" fill="#bae6fd">1.842 Mã Vật Tư Solar</text>

        <rect x="820" y="148" width="380" height="250" rx="34" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="854" y="206" font-family="-apple-system, sans-serif" font-size="23" font-weight="700" fill="#94a3b8">QUỸ TIỀN MẶT &amp; NGÂN HÀNG</text>
        <text x="854" y="294" font-family="-apple-system, sans-serif" font-size="56" font-weight="900" fill="#34d399">3,92 Tỷ</text>
        <text x="854" y="352" font-family="-apple-system, sans-serif" font-size="23" font-weight="700" fill="#cbd5e1">Đối soát sao kê tự động</text>

        <rect x="0" y="434" width="1200" height="720" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="48" y="508" font-family="-apple-system, sans-serif" font-size="32" font-weight="800" fill="#ffffff">Biểu Đồ Dòng Tiền &amp; Lợi Nhuận Thực Tế 12 Tháng</text>
        <g transform="translate(70, 560)">
          <rect x="0" y="310" width="68" height="210" rx="14" fill="#0284c7" />
          <rect x="92" y="270" width="68" height="250" rx="14" fill="#0284c7" />
          <rect x="184" y="240" width="68" height="280" rx="14" fill="#0284c7" />
          <rect x="276" y="200" width="68" height="320" rx="14" fill="#38bdf8" />
          <rect x="368" y="220" width="68" height="300" rx="14" fill="#38bdf8" />
          <rect x="460" y="160" width="68" height="360" rx="14" fill="#38bdf8" />
          <rect x="552" y="130" width="68" height="390" rx="14" fill="#fbbf24" />
          <rect x="644" y="110" width="68" height="410" rx="14" fill="#fbbf24" />
          <rect x="736" y="85" width="68" height="435" rx="14" fill="#fbbf24" />
          <rect x="828" y="55" width="68" height="465" rx="14" fill="url(#ctaGold)" />
          <rect x="920" y="20" width="68" height="500" rx="14" fill="url(#ctaGold)" />
        </g>

        <rect x="0" y="1190" width="1200" height="830" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="48" y="1264" font-family="-apple-system, sans-serif" font-size="32" font-weight="800" fill="#ffffff">Đơn Hàng &amp; Lệnh Điều Phối Kho Thời Gian Thực</text>
        <rect x="44" y="1310" width="1112" height="140" rx="26" fill="#070c18" fill-opacity="0.7" stroke="#334155" stroke-width="1.5" />
        <text x="80" y="1372" font-family="-apple-system, sans-serif" font-size="29" font-weight="800" fill="#fde047">#DH-2026-4821 • Combo Hybrid 12kW + 14.3kWh Lithium</text>
        <text x="80" y="1418" font-family="-apple-system, sans-serif" font-size="24" font-weight="600" fill="#cbd5e1">Khách hàng: Công ty Xây lắp Điện Tây Nguyên • Giá trị: 164.800.000 đ</text>

        <rect x="44" y="1480" width="1112" height="140" rx="26" fill="#070c18" fill-opacity="0.7" stroke="#334155" stroke-width="1.5" />
        <text x="80" y="1542" font-family="-apple-system, sans-serif" font-size="29" font-weight="800" fill="#38bdf8">#DH-2026-4820 • 60 Tấm Pin Jinko Solar 585W N-Type</text>
        <text x="80" y="1588" font-family="-apple-system, sans-serif" font-size="24" font-weight="600" fill="#cbd5e1">Kho xuất: SUNGO Gia Lai • Đã quét đủ Serial bảo hành • 118.200.000 đ</text>
      </g>
    `
  },
  {
    file: '02-ipad-pos-scanner.png',
    badge: 'BRANCH POS & NATIVE BARCODE',
    headline: 'Bán Hàng POS Tại Quầy & Quét Mã Vạch Tức Thời',
    subline: 'Tự động áp khung giá Đại lý / Thợ lắp đặt / Bán lẻ và kiểm tra hạn mức công nợ',
    accentColor: '#38bdf8',
    screenContent: `
      <rect x="0" y="0" width="1020" height="2020" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="44" y="76" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#ffffff">Danh Mục Vật Tư Điện Mặt Trời (Kho Chi Nhánh)</text>

      <rect x="40" y="116" width="940" height="90" rx="26" fill="#070c18" fill-opacity="0.75" stroke="#38bdf8" stroke-width="2" />
      <text x="80" y="172" font-family="-apple-system, sans-serif" font-size="28" font-weight="600" fill="#94a3b8">Tìm tên vật tư, SKU hoặc chạm Camera quét QR...</text>

      <!-- Product Grid Cards -->
      <rect x="40" y="244" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="72" y="316" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Inverter Deye 6kW Hybrid</text>
      <text x="72" y="362" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: INV-DEYE-6K-SG04</text>
      <text x="72" y="454" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">21.500.000 đ</text>
      <text x="72" y="532" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 28 máy</text>

      <rect x="528" y="244" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="560" y="316" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Pin Jinko Tiger Neo 585W</text>
      <text x="560" y="362" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: PV-JINKO-585N</text>
      <text x="560" y="454" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">1.970.000 đ</text>
      <text x="560" y="532" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 520 tấm</text>

      <rect x="40" y="636" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="72" y="708" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Pin Lưu Trữ LFP 51.2V 100Ah</text>
      <text x="72" y="754" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: BAT-SUNGO-5K12</text>
      <text x="72" y="846" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">19.800.000 đ</text>
      <text x="72" y="924" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 19 pack</text>

      <rect x="528" y="636" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="560" y="708" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Tủ Điện Solar Hybrid 6kW</text>
      <text x="560" y="754" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: CAB-HYB-6KW</text>
      <text x="560" y="846" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">2.850.000 đ</text>
      <text x="560" y="924" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 34 bộ</text>

      <!-- Right Checkout Cart Panel -->
      <rect x="1056" y="0" width="560" height="2020" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="1096" y="76" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#fbbf24">Giỏ Hàng POS (Đại Lý Cấp 1)</text>

      <rect x="1088" y="120" width="496" height="140" rx="24" fill="#070c18" fill-opacity="0.7" />
      <text x="1116" y="176" font-family="-apple-system, sans-serif" font-size="26" font-weight="800" fill="#ffffff">01 × Inverter Deye 6kW Hybrid</text>
      <text x="1116" y="226" font-family="-apple-system, sans-serif" font-size="25" font-weight="700" fill="#fde047">21.500.000 đ</text>

      <rect x="1088" y="280" width="496" height="140" rx="24" fill="#070c18" fill-opacity="0.7" />
      <text x="1116" y="336" font-family="-apple-system, sans-serif" font-size="26" font-weight="800" fill="#ffffff">12 × Pin Jinko Tiger Neo 585W</text>
      <text x="1116" y="386" font-family="-apple-system, sans-serif" font-size="25" font-weight="700" fill="#fde047">23.640.000 đ</text>

      <rect x="1088" y="1560" width="496" height="180" rx="28" fill="#fbbf24" fill-opacity="0.16" stroke="#fbbf24" stroke-width="2" />
      <text x="1120" y="1626" font-family="-apple-system, sans-serif" font-size="24" font-weight="700" fill="#fde047">TỔNG THANH TOÁN</text>
      <text x="1120" y="1702" font-family="-apple-system, sans-serif" font-size="48" font-weight="900" fill="#ffffff">45.140.000 đ</text>

      <rect x="1088" y="1780" width="496" height="120" rx="30" fill="url(#ctaGold)" />
      <text x="1336" y="1852" font-family="-apple-system, sans-serif" font-size="30" font-weight="900" text-anchor="middle" fill="#090e1a">CHỐT ĐƠN &amp; IN PHIẾU AIRPRINT</text>
    `
  },
  {
    file: '03-ipad-warehouse-serial.png',
    badge: 'WMS • SERIAL TRACEABILITY',
    headline: 'Điều Phối Xuất Nhập Kho & Truy Xuất Serial Chính Xác',
    subline: 'Phân luồng kho xuất đa chi nhánh, quét Serial nối tiếp và lưu ảnh chứng từ giao hàng',
    accentColor: '#10b981',
    screenContent: `
      <rect x="0" y="0" width="1616" height="2020" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="56" y="86" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" fill="#ffffff">Thực Xuất Kho &amp; Gán Serial Bảo Hành — Đơn #DH-2026-4821</text>
      <text x="56" y="142" font-family="-apple-system, sans-serif" font-size="27" font-weight="600" fill="#6ee7b7">● Chốt chỉ định kho: Kho Tổng Thủ Đức • Trạng thái: Đang soạn hàng &amp; quét Serial</text>

      <rect x="56" y="200" width="1504" height="240" rx="32" fill="#070c18" fill-opacity="0.72" stroke="#34d399" stroke-width="2" />
      <text x="96" y="268" font-family="-apple-system, sans-serif" font-size="32" font-weight="800" fill="#ffffff">1. Biến tần Hybrid Deye 12kW 3 Pha (SL: 02 Máy)</text>
      <rect x="96" y="304" width="1160" height="94" rx="22" fill="#0f172a" stroke="#475569" stroke-width="2" />
      <text x="132" y="362" font-family="monospace" font-size="29" font-weight="800" fill="#34d399">SG26-DEYE12K-889241, SG26-DEYE12K-889245</text>
      <rect x="1280" y="304" width="240" height="94" rx="22" fill="url(#ctaGold)" />
      <text x="1400" y="362" font-family="-apple-system, sans-serif" font-size="28" font-weight="900" text-anchor="middle" fill="#090e1a">Quét Tiếp</text>

      <rect x="56" y="476" width="1504" height="240" rx="32" fill="#070c18" fill-opacity="0.72" stroke="#34d399" stroke-width="2" />
      <text x="96" y="544" font-family="-apple-system, sans-serif" font-size="32" font-weight="800" fill="#ffffff">2. Pin Lưu Trữ Lithium LiFePO4 51.2V 280Ah (SL: 01 Pack)</text>
      <rect x="96" y="580" width="1160" height="94" rx="22" fill="#0f172a" stroke="#475569" stroke-width="2" />
      <text x="132" y="638" font-family="monospace" font-size="29" font-weight="800" fill="#34d399">SG26-BAT14K-330192</text>
      <rect x="1280" y="580" width="240" height="94" rx="22" fill="url(#ctaGold)" />
      <text x="1400" y="638" font-family="-apple-system, sans-serif" font-size="28" font-weight="900" text-anchor="middle" fill="#090e1a">Quét QR</text>

      <rect x="56" y="1750" width="1504" height="136" rx="36" fill="#10b981" stroke="#6ee7b7" stroke-width="2.5" />
      <text x="808" y="1832" font-family="-apple-system, sans-serif" font-size="36" font-weight="900" text-anchor="middle" fill="#052e16">✓ HOÀN TẤT XUẤT KHO, TRỪ TỒN FIFO &amp; KÍCH HOẠT BẢO HÀNH</text>
    `
  },
  {
    file: '04-ipad-boq-airprint.png',
    badge: 'SOLAR BOQ & QUICKLOOK PDF',
    headline: 'Thiết Kế Cấu Hình BOQ & Xem Chứng Từ PDF Chuẩn Gốc',
    subline: 'Hỗ trợ trọn bộ Ongrid, Hybrid, Độc lập Offgrid & Bơm Năng Lượng Mặt Trời',
    accentColor: '#f59e0b',
    screenContent: `
      <rect x="0" y="0" width="1616" height="2020" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="56" y="88" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">Cấu Hình Báo Giá Kỹ Thuật BOQ — Hệ Thống Hybrid 20kWp</text>

      <rect x="56" y="146" width="1504" height="1280" rx="32" fill="#f8fafc" />
      <text x="110" y="238" font-family="-apple-system, sans-serif" font-size="38" font-weight="900" fill="#0f172a">CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO</text>
      <text x="110" y="286" font-family="-apple-system, sans-serif" font-size="24" font-weight="600" fill="#475569">419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM • MST: 0315614349</text>
      <line x1="110" y1="324" x2="1506" y2="324" stroke="#f59e0b" stroke-width="5" />

      <text x="808" y="406" font-family="-apple-system, sans-serif" font-size="42" font-weight="900" text-anchor="middle" fill="#0f172a">BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI LƯU TRỮ</text>
      <rect x="110" y="460" width="1396" height="84" rx="14" fill="#0f172a" />
      <text x="148" y="514" font-family="-apple-system, sans-serif" font-size="25" font-weight="800" fill="#fbbf24">HẠNG MỤC VẬT TƯ CHÍNH HÃNG</text>
      <text x="1468" y="514" font-family="-apple-system, sans-serif" font-size="25" font-weight="800" text-anchor="end" fill="#fbbf24">THÀNH TIỀN</text>

      <text x="148" y="616" font-family="-apple-system, sans-serif" font-size="28" font-weight="700" fill="#0f172a">1. Tấm pin mặt trời Jinko Solar Tiger Neo 585W N-Type (36 Tấm)</text>
      <text x="1468" y="616" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">70.920.000 đ</text>

      <text x="148" y="706" font-family="-apple-system, sans-serif" font-size="28" font-weight="700" fill="#0f172a">2. Biến tần Hybrid Deye 20kW 3 Pha Áp Cao Chính Hãng (01 Máy)</text>
      <text x="1468" y="706" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">56.500.000 đ</text>

      <text x="148" y="796" font-family="-apple-system, sans-serif" font-size="28" font-weight="700" fill="#0f172a">3. Tổ hợp Pin Lưu Trữ Lithium High-Voltage 30.72kWh (01 Hệ)</text>
      <text x="1468" y="796" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">112.000.000 đ</text>

      <text x="148" y="886" font-family="-apple-system, sans-serif" font-size="28" font-weight="700" fill="#0f172a">4. Tủ điện bảo vệ AC/DC, Khung giàn nhôm Anode &amp; Nhân công lắp đặt</text>
      <text x="1468" y="886" font-family="-apple-system, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">34.580.000 đ</text>

      <rect x="110" y="980" width="1396" height="120" rx="20" fill="#fef3c7" stroke="#f59e0b" stroke-width="3" />
      <text x="148" y="1054" font-family="-apple-system, sans-serif" font-size="34" font-weight="900" fill="#92400e">TỔNG CỘNG ĐẦU TƯ TRỌN GÓI</text>
      <text x="1468" y="1054" font-family="-apple-system, sans-serif" font-size="40" font-weight="900" text-anchor="end" fill="#b45309">274.000.000 VNĐ</text>

      <rect x="56" y="1760" width="730" height="132" rx="34" fill="url(#ctaGold)" />
      <text x="421" y="1838" font-family="-apple-system, sans-serif" font-size="33" font-weight="900" text-anchor="middle" fill="#090e1a">In AirPrint / Xuất PDF QuickLook</text>

      <rect x="830" y="1760" width="730" height="132" rx="34" fill="#0284c7" stroke="#7dd3fc" stroke-width="2.5" />
      <text x="1195" y="1838" font-family="-apple-system, sans-serif" font-size="33" font-weight="800" text-anchor="middle" fill="#ffffff">Gửi Link Ký Báo Giá Điện Tử</text>
    `
  }
];

async function generateAllScreenshots() {
  for (const s of iphoneScreens) {
    const svg = buildIphoneFrame(s);
    const outPath = path.join(iphoneDir, s.file);
    await sharp(Buffer.from(svg))
      .resize(1320, 2868)
      .flatten({ background: '#040710' })
      .removeAlpha()
      .png({ compressionLevel: 9 })
      .toFile(outPath);
    console.log('✔ iPhone 6.9" (1320x2868):', outPath);
  }

  for (const s of ipadScreens) {
    const svg = buildIpadFrame(s);
    const outPath = path.join(ipadDir, s.file);
    await sharp(Buffer.from(svg))
      .resize(2064, 2752)
      .flatten({ background: '#040710' })
      .removeAlpha()
      .png({ compressionLevel: 9 })
      .toFile(outPath);
    console.log('✔ iPad Pro 13" (2064x2752):', outPath);
  }
}

generateAllScreenshots().catch(err => {
  console.error('Screenshot generation error:', err);
  process.exit(1);
});
