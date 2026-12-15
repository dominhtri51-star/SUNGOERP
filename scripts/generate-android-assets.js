const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const androidResDir = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
const playAssetsDir = path.join(__dirname, '..', 'playstore-assets');
const phoneShotsDir = path.join(playAssetsDir, 'screenshots', 'phone');
const tabletShotsDir = path.join(playAssetsDir, 'screenshots', 'tablet');

fs.mkdirSync(phoneShotsDir, { recursive: true });
fs.mkdirSync(tabletShotsDir, { recursive: true });

// 1. FULL LIQUID GLASS ICON (512x512 Play Store + Legacy/Round Launcher Icons)
const svgFullIcon1024 = `
<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="lgBase" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#112240" />
      <stop offset="48%" stop-color="#0d182e" />
      <stop offset="100%" stop-color="#070c18" />
    </linearGradient>
    <radialGradient id="causticAmber" cx="35%" cy="28%" r="52%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.34" />
      <stop offset="60%" stop-color="#f59e0b" stop-opacity="0.08" />
      <stop offset="100%" stop-color="#070c18" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="causticCyan" cx="72%" cy="68%" r="54%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.30" />
      <stop offset="65%" stop-color="#0284c7" stop-opacity="0.08" />
      <stop offset="100%" stop-color="#070c18" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="glassPlate" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.18" />
      <stop offset="40%" stop-color="#ffffff" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.10" />
    </linearGradient>
    <linearGradient id="glassBorder" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.55" />
      <stop offset="45%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.35" />
    </linearGradient>
    <linearGradient id="specularSheen" x1="0%" y1="0%" x2="70%" y2="70%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.24" />
      <stop offset="48%" stop-color="#ffffff" stop-opacity="0.03" />
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="sunOrb" x1="20%" y1="0%" x2="80%" y2="100%">
      <stop offset="0%" stop-color="#fef9c3" />
      <stop offset="42%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#ea580c" />
    </linearGradient>
    <linearGradient id="panelGlass" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.88" />
      <stop offset="50%" stop-color="#0284c7" stop-opacity="0.84" />
      <stop offset="100%" stop-color="#0c4a6e" stop-opacity="0.94" />
    </linearGradient>
    <linearGradient id="goldWord" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
    <clipPath id="plateClip">
      <rect x="96" y="88" width="832" height="632" rx="168" />
    </clipPath>
  </defs>

  <rect width="1024" height="1024" fill="url(#lgBase)" />
  <rect width="1024" height="1024" fill="url(#causticAmber)" />
  <rect width="1024" height="1024" fill="url(#causticCyan)" />

  <rect x="96" y="88" width="832" height="632" rx="168" fill="url(#glassPlate)" stroke="url(#glassBorder)" stroke-width="4" />
  <path clip-path="url(#plateClip)" d="M 96 88 L 928 88 L 928 265 C 680 320 360 278 96 375 Z" fill="url(#specularSheen)" />

  <g transform="translate(512, 298)">
    <circle cx="0" cy="0" r="126" fill="#fbbf24" fill-opacity="0.16" />
    <circle cx="0" cy="0" r="96" fill="url(#sunOrb)" />
    <ellipse cx="-24" cy="-36" rx="46" ry="22" transform="rotate(-24 -24 -36)" fill="#ffffff" fill-opacity="0.42" />
    <line x1="0" y1="-130" x2="0" y2="-158" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="92" y1="-92" x2="112" y2="-112" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="130" y1="0" x2="158" y2="0" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="-92" y1="-92" x2="-112" y2="-112" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="-130" y1="0" x2="-158" y2="0" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
  </g>

  <g transform="translate(512, 474)">
    <polygon points="-258,138 258,138 202,-68 -202,-68" fill="url(#panelGlass)" stroke="#fef08a" stroke-width="10" stroke-linejoin="round" />
    <polygon points="-196,-62 42,-62 -74,132 -250,132" fill="#ffffff" fill-opacity="0.14" />
    <line x1="-102" y1="-68" x2="-130" y2="138" stroke="#bae6fd" stroke-opacity="0.78" stroke-width="5.5" />
    <line x1="0" y1="-68" x2="0" y2="138" stroke="#fde047" stroke-width="6.5" />
    <line x1="102" y1="-68" x2="130" y2="138" stroke="#bae6fd" stroke-opacity="0.78" stroke-width="5.5" />
    <line x1="-218" y1="-4" x2="218" y2="-4" stroke="#bae6fd" stroke-opacity="0.72" stroke-width="4.5" />
    <line x1="-238" y1="64" x2="238" y2="64" stroke="#bae6fd" stroke-opacity="0.78" stroke-width="5" />
    <polygon points="-54,140 54,140 76,178 -76,178" fill="#1e293b" fill-opacity="0.85" stroke="#fbbf24" stroke-width="5.5" stroke-linejoin="round" />
  </g>

  <text x="512" y="838" font-family="'Helvetica Neue', Arial, sans-serif" font-size="94" font-weight="900" letter-spacing="12" text-anchor="middle" fill="url(#goldWord)">SUNGO</text>
  <text x="512" y="906" font-family="'Helvetica Neue', Arial, sans-serif" font-size="36" font-weight="800" letter-spacing="16" text-anchor="middle" fill="#e2e8f0">ERP SOLAR</text>
</svg>`;

// 2. ADAPTIVE ICON FOREGROUND (108dp canvas -> inner 62% safe zone on transparent RGBA)
const svgAdaptiveForeground432 = `
<svg width="432" height="432" viewBox="0 0 432 432" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="fgGlass" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.18" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.12" />
    </linearGradient>
    <linearGradient id="fgRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.58" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.40" />
    </linearGradient>
    <linearGradient id="fgSun" x1="20%" y1="0%" x2="80%" y2="100%">
      <stop offset="0%" stop-color="#fef9c3" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#ea580c" />
    </linearGradient>
    <linearGradient id="fgPanel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="55%" stop-color="#0284c7" />
      <stop offset="100%" stop-color="#0c4a6e" />
    </linearGradient>
    <linearGradient id="fgGold" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="50%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
  </defs>

  <!-- Centered inside 264x264 safe circle (84..348) -->
  <rect x="96" y="88" width="240" height="190" rx="48" fill="url(#fgGlass)" stroke="url(#fgRim)" stroke-width="2" />

  <g transform="translate(216, 150)">
    <circle cx="0" cy="0" r="36" fill="#fbbf24" fill-opacity="0.18" />
    <circle cx="0" cy="0" r="28" fill="url(#fgSun)" />
    <line x1="0" y1="-38" x2="0" y2="-46" stroke="#fef08a" stroke-width="4.5" stroke-linecap="round" />
    <line x1="27" y1="-27" x2="33" y2="-33" stroke="#fef08a" stroke-width="4.5" stroke-linecap="round" />
    <line x1="38" y1="0" x2="46" y2="0" stroke="#fef08a" stroke-width="4.5" stroke-linecap="round" />
    <line x1="-27" y1="-27" x2="-33" y2="-33" stroke="#fef08a" stroke-width="4.5" stroke-linecap="round" />
    <line x1="-38" y1="0" x2="-46" y2="0" stroke="#fef08a" stroke-width="4.5" stroke-linecap="round" />
  </g>

  <g transform="translate(216, 204)">
    <polygon points="-76,42 76,42 58,-20 -58,-20" fill="url(#fgPanel)" stroke="#fef08a" stroke-width="3.2" stroke-linejoin="round" />
    <line x1="-30" y1="-20" x2="-38" y2="42" stroke="#bae6fd" stroke-width="1.8" />
    <line x1="0" y1="-20" x2="0" y2="42" stroke="#fde047" stroke-width="2.2" />
    <line x1="30" y1="-20" x2="38" y2="42" stroke="#bae6fd" stroke-width="1.8" />
    <line x1="-64" y1="0" x2="64" y2="0" stroke="#bae6fd" stroke-width="1.6" />
    <line x1="-70" y1="20" x2="70" y2="20" stroke="#bae6fd" stroke-width="1.6" />
    <polygon points="-16,43 16,43 24,54 -24,54" fill="#1e293b" stroke="#fbbf24" stroke-width="1.8" stroke-linejoin="round" />
  </g>

  <text x="216" y="316" font-family="'Helvetica Neue', Arial, sans-serif" font-size="30" font-weight="900" letter-spacing="3" text-anchor="middle" fill="url(#fgGold)">SUNGO</text>
  <text x="216" y="338" font-family="'Helvetica Neue', Arial, sans-serif" font-size="13" font-weight="800" letter-spacing="4" text-anchor="middle" fill="#e2e8f0">ERP SOLAR</text>
</svg>`;

function buildSplashSvg(width, height) {
  const minDim = Math.min(width, height);
  const scale = (minDim / 900).toFixed(3);
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  return `
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="spAmber" cx="46%" cy="45%" r="36%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.20" />
      <stop offset="100%" stop-color="#090e1a" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="spCyan" cx="55%" cy="54%" r="38%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#090e1a" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="spGlass" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
      <stop offset="45%" stop-color="#ffffff" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.10" />
    </linearGradient>
    <linearGradient id="spRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.12" />
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.38" />
    </linearGradient>
    <linearGradient id="spGold" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#d97706" />
    </linearGradient>
    <linearGradient id="spSun" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#fef9c3" />
      <stop offset="50%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#ea580c" />
    </linearGradient>
    <linearGradient id="spPanel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#0c4a6e" />
    </linearGradient>
  </defs>

  <rect width="${width}" height="${height}" fill="#090e1a" />
  <rect width="${width}" height="${height}" fill="url(#spAmber)" />
  <rect width="${width}" height="${height}" fill="url(#spCyan)" />

  <g transform="translate(${cx}, ${cy}) scale(${scale})">
    <rect x="-132" y="-176" width="264" height="264" rx="64" fill="url(#spGlass)" stroke="url(#spRim)" stroke-width="2.5" />
    <g transform="translate(0, -88)">
      <circle cx="0" cy="0" r="35" fill="url(#spSun)" />
      <line x1="0" y1="-48" x2="0" y2="-58" stroke="#fef08a" stroke-width="5.5" stroke-linecap="round" />
      <line x1="34" y1="-34" x2="42" y2="-42" stroke="#fef08a" stroke-width="5.5" stroke-linecap="round" />
      <line x1="48" y1="0" x2="58" y2="0" stroke="#fef08a" stroke-width="5.5" stroke-linecap="round" />
      <line x1="-34" y1="-34" x2="-42" y2="-42" stroke="#fef08a" stroke-width="5.5" stroke-linecap="round" />
      <line x1="-48" y1="0" x2="-58" y2="0" stroke="#fef08a" stroke-width="5.5" stroke-linecap="round" />
    </g>
    <g transform="translate(0, -22)">
      <polygon points="-90,50 90,50 70,-22 -70,-22" fill="url(#spPanel)" stroke="#fef08a" stroke-width="4.5" stroke-linejoin="round" />
      <line x1="-35" y1="-22" x2="-44" y2="50" stroke="#bae6fd" stroke-width="2.2" />
      <line x1="0" y1="-22" x2="0" y2="50" stroke="#fde047" stroke-width="2.6" />
      <line x1="35" y1="-22" x2="44" y2="50" stroke="#bae6fd" stroke-width="2.2" />
      <line x1="-76" y1="-1" x2="76" y2="-1" stroke="#bae6fd" stroke-width="2" />
      <line x1="-82" y1="23" x2="82" y2="23" stroke="#bae6fd" stroke-width="2" />
      <polygon points="-20,52 20,52 28,66 -28,66" fill="#1e293b" stroke="#fbbf24" stroke-width="2.2" stroke-linejoin="round" />
    </g>
    <text x="0" y="148" font-family="'Helvetica Neue', Arial, sans-serif" font-size="44" font-weight="900" letter-spacing="6" text-anchor="middle" fill="url(#spGold)">SUNGO ERP</text>
    <text x="0" y="184" font-family="'Helvetica Neue', Arial, sans-serif" font-size="17" font-weight="700" letter-spacing="5" text-anchor="middle" fill="#cbd5e1">SMART SOLAR ENTERPRISE</text>
  </g>
</svg>`;
}

// 3. GOOGLE PLAY FEATURE GRAPHIC (1024 x 500 PNG)
const svgFeatureGraphic1024x500 = `
<svg width="1024" height="500" viewBox="0 0 1024 500" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="fgBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f213e" />
      <stop offset="52%" stop-color="#091224" />
      <stop offset="100%" stop-color="#040711" />
    </linearGradient>
    <radialGradient id="fgOrbGold" cx="22%" cy="38%" r="48%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.30" />
      <stop offset="100%" stop-color="#040711" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="fgOrbCyan" cx="82%" cy="68%" r="52%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.26" />
      <stop offset="100%" stop-color="#040711" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="glassCard" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.10" />
    </linearGradient>
    <linearGradient id="glassRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.12" />
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.36" />
    </linearGradient>
    <linearGradient id="goldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="50%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
    <linearGradient id="panelBlue" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#0369a1" />
    </linearGradient>
  </defs>

  <rect width="1024" height="500" fill="url(#fgBg)" />
  <rect width="1024" height="500" fill="url(#fgOrbGold)" />
  <rect width="1024" height="500" fill="url(#fgOrbCyan)" />

  <!-- Left Liquid Glass Emblem Card -->
  <g transform="translate(64, 86)">
    <rect x="0" y="0" width="248" height="248" rx="60" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
    <g transform="translate(124, 82)">
      <circle cx="0" cy="0" r="34" fill="url(#goldGrad)" />
      <line x1="0" y1="-46" x2="0" y2="-56" stroke="#fef08a" stroke-width="5" stroke-linecap="round" />
      <line x1="33" y1="-33" x2="40" y2="-40" stroke="#fef08a" stroke-width="5" stroke-linecap="round" />
      <line x1="46" y1="0" x2="56" y2="0" stroke="#fef08a" stroke-width="5" stroke-linecap="round" />
      <line x1="-33" y1="-33" x2="-40" y2="-40" stroke="#fef08a" stroke-width="5" stroke-linecap="round" />
      <line x1="-46" y1="0" x2="-56" y2="0" stroke="#fef08a" stroke-width="5" stroke-linecap="round" />
    </g>
    <g transform="translate(124, 152)">
      <polygon points="-84,46 84,46 65,-20 -65,-20" fill="url(#panelBlue)" stroke="#fef08a" stroke-width="4" stroke-linejoin="round" />
      <line x1="-32" y1="-20" x2="-41" y2="46" stroke="#bae6fd" stroke-width="2" />
      <line x1="0" y1="-20" x2="0" y2="46" stroke="#fde047" stroke-width="2.5" />
      <line x1="32" y1="-20" x2="41" y2="46" stroke="#bae6fd" stroke-width="2" />
      <line x1="-70" y1="0" x2="70" y2="0" stroke="#bae6fd" stroke-width="1.8" />
      <line x1="-76" y1="22" x2="76" y2="22" stroke="#bae6fd" stroke-width="1.8" />
      <polygon points="-18,47 18,47 26,60 -26,60" fill="#1e293b" stroke="#fbbf24" stroke-width="2" stroke-linejoin="round" />
    </g>

    <rect x="0" y="274" width="248" height="50" rx="25" fill="#10b981" fill-opacity="0.20" stroke="#34d399" stroke-width="1.5" />
    <circle cx="30" cy="299" r="6" fill="#34d399" />
    <text x="136" y="305" font-family="'Helvetica Neue', Arial, sans-serif" font-size="16" font-weight="800" text-anchor="middle" fill="#6ee7b7">Hội sở • Gia Lai • BMT</text>
  </g>

  <!-- Right Enterprise Hero Copy -->
  <g transform="translate(356, 98)">
    <rect x="0" y="0" width="320" height="38" rx="19" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="1.5" />
    <text x="160" y="25" font-family="'Helvetica Neue', Arial, sans-serif" font-size="14" font-weight="800" letter-spacing="2.5" text-anchor="middle" fill="#fde047">SMART SOLAR ENTERPRISE</text>

    <text x="0" y="108" font-family="'Helvetica Neue', Arial, sans-serif" font-size="62" font-weight="900" letter-spacing="2" fill="#ffffff"><tspan fill="url(#goldGrad)">SUNGO</tspan> ERP</text>
    <text x="0" y="156" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="700" fill="#e2e8f0">Hệ Thống Quản Trị Điện Mặt Trời Đa Chi Nhánh</text>
    <text x="0" y="192" font-family="'Helvetica Neue', Arial, sans-serif" font-size="18" font-weight="500" fill="#94a3b8">Đồng bộ tồn kho FIFO, tài chính, nhân sự &amp; bảo hành thời gian thực</text>

    <!-- 4 Feature Pills -->
    <g transform="translate(0, 228)">
      <rect x="0" y="0" width="290" height="48" rx="16" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="1.5" />
      <text x="20" y="30" font-family="'Helvetica Neue', Arial, sans-serif" font-size="16" font-weight="700" fill="#fef08a">●  Quét QR / Barcode Serial Kho</text>

      <rect x="308" y="0" width="296" height="48" rx="16" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="1.5" />
      <text x="328" y="30" font-family="'Helvetica Neue', Arial, sans-serif" font-size="16" font-weight="700" fill="#bae6fd">●  Bán Hàng POS &amp; Giá Đại Lý</text>

      <rect x="0" y="62" width="290" height="48" rx="16" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="1.5" />
      <text x="20" y="92" font-family="'Helvetica Neue', Arial, sans-serif" font-size="16" font-weight="700" fill="#6ee7b7">●  Báo Giá Kỹ Thuật BOQ &amp; PDF</text>

      <rect x="308" y="62" width="296" height="48" rx="16" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="1.5" />
      <text x="328" y="92" font-family="'Helvetica Neue', Arial, sans-serif" font-size="16" font-weight="700" fill="#e2e8f0">●  Mở Khóa Vân Tay &amp; GPS HR</text>
    </g>
  </g>
</svg>`;

function escXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 4. ANDROID PHONE SCREENSHOT FRAME (1080 x 1920 — 9:16 portrait, Google Play max 2:1 compliant!)
function buildAndroidPhoneFrame({ badge, headline1, headline2, subline, accentColor, screenContent }) {
  return `
<svg width="1080" height="1920" viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0d1b36" />
      <stop offset="50%" stop-color="#081020" />
      <stop offset="100%" stop-color="#040710" />
    </linearGradient>
    <radialGradient id="topOrb" cx="30%" cy="15%" r="55%">
      <stop offset="0%" stop-color="${accentColor}" stop-opacity="0.28" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="btmOrb" cx="80%" cy="78%" r="55%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="glassCard" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.09" />
    </linearGradient>
    <linearGradient id="glassRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
      <stop offset="45%" stop-color="#ffffff" stop-opacity="0.12" />
      <stop offset="100%" stop-color="${accentColor}" stop-opacity="0.38" />
    </linearGradient>
    <linearGradient id="ctaGold" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#ea580c" />
    </linearGradient>
  </defs>

  <rect width="1080" height="1920" fill="url(#bgGrad)" />
  <rect width="1080" height="1920" fill="url(#topOrb)" />
  <rect width="1080" height="1920" fill="url(#btmOrb)" />

  <!-- Marketing Header -->
  <g transform="translate(540, 82)">
    <rect x="-210" y="-30" width="420" height="48" rx="24" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="1.8" />
    <text x="0" y="2" font-family="'Helvetica Neue', Arial, sans-serif" font-size="20" font-weight="800" letter-spacing="2.5" text-anchor="middle" fill="#fde047">${escXml(badge)}</text>
    <text x="0" y="74" font-family="'Helvetica Neue', Arial, sans-serif" font-size="50" font-weight="900" text-anchor="middle" fill="#ffffff">${escXml(headline1)}</text>
    <text x="0" y="134" font-family="'Helvetica Neue', Arial, sans-serif" font-size="50" font-weight="900" text-anchor="middle" fill="${accentColor}">${escXml(headline2)}</text>
    <text x="0" y="182" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" text-anchor="middle" fill="#cbd5e1">${escXml(subline)}</text>
  </g>

  <!-- Android Flagship Phone Bezel (Punch-Hole Camera) -->
  <g transform="translate(64, 304)">
    <rect x="0" y="0" width="952" height="1564" rx="74" fill="#1e293b" stroke="url(#glassRim)" stroke-width="5" />
    <rect x="18" y="18" width="916" height="1528" rx="58" fill="#070b15" />

    <!-- Android Punch-Hole Front Camera + Status Bar -->
    <circle cx="476" cy="52" r="13" fill="#000000" stroke="#334155" stroke-width="2" />
    <text x="72" y="60" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="800" fill="#f8fafc">09:41</text>
    <text x="880" y="60" font-family="'Helvetica Neue', Arial, sans-serif" font-size="21" font-weight="800" text-anchor="end" fill="#34d399">5G  100%</text>

    <!-- Scaled Inner Screen Content (992 x 1920 -> 0.75x inside 916 x 1440) -->
    <g transform="translate(104, 92) scale(0.75)">
      ${screenContent}
    </g>

    <!-- Android Gesture Navigation Pill -->
    <rect x="376" y="1522" width="200" height="7" rx="3.5" fill="#cbd5e1" fill-opacity="0.55" />
  </g>
</svg>`;
}

// 5. ANDROID TABLET SCREENSHOT FRAME (1600 x 2560 — 10:16 portrait, serves 7" & 10" Tablet slots!)
function buildAndroidTabletFrame({ badge, headline, subline, accentColor, screenContent }) {
  return `
<svg width="1600" height="2560" viewBox="0 0 1600 2560" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgPad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0d1b36" />
      <stop offset="50%" stop-color="#081020" />
      <stop offset="100%" stop-color="#040710" />
    </linearGradient>
    <radialGradient id="padOrbA" cx="25%" cy="18%" r="55%">
      <stop offset="0%" stop-color="${accentColor}" stop-opacity="0.26" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="padOrbB" cx="78%" cy="80%" r="55%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#040710" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="glassCard" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.09" />
    </linearGradient>
    <linearGradient id="glassRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.12" />
      <stop offset="100%" stop-color="${accentColor}" stop-opacity="0.36" />
    </linearGradient>
    <linearGradient id="ctaGold" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#ea580c" />
    </linearGradient>
  </defs>

  <rect width="1600" height="2560" fill="url(#bgPad)" />
  <rect width="1600" height="2560" fill="url(#padOrbA)" />
  <rect width="1600" height="2560" fill="url(#padOrbB)" />

  <g transform="translate(800, 118)">
    <rect x="-260" y="-32" width="520" height="54" rx="27" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
    <text x="0" y="4" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="800" letter-spacing="3" text-anchor="middle" fill="#fde047">${escXml(badge)}</text>
    <text x="0" y="92" font-family="'Helvetica Neue', Arial, sans-serif" font-size="56" font-weight="900" text-anchor="middle" fill="#ffffff">${escXml(headline)}</text>
    <text x="0" y="152" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="600" text-anchor="middle" fill="#cbd5e1">${escXml(subline)}</text>
  </g>

  <!-- Android Tablet Slim Bezel -->
  <g transform="translate(88, 348)">
    <rect x="0" y="0" width="1424" height="2124" rx="72" fill="#1e293b" stroke="url(#glassRim)" stroke-width="5" />
    <rect x="24" y="24" width="1376" height="2076" rx="54" fill="#070b15" />

    <!-- Android Tablet Status Bar -->
    <text x="72" y="74" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#cbd5e1">09:41  Th 3, 15 Thg 12</text>
    <text x="1352" y="74" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" text-anchor="end" fill="#34d399">Wi-Fi 6  100%</text>

    <g transform="translate(56, 112) scale(0.812)">
      ${screenContent}
    </g>

    <rect x="572" y="2074" width="280" height="8" rx="4" fill="#cbd5e1" fill-opacity="0.5" />
  </g>
</svg>`;
}

const phoneScreens = [
  {
    file: '01-android-biometric-login.png',
    badge: 'SUNGO ERP • ĐA CHI NHÁNH',
    headline1: 'Quản Trị Đa Chi Nhánh',
    headline2: 'Mở Khóa Vân Tay Bảo Mật',
    subline: 'Kết nối tức thời Hội sở, Gia Lai, BMT & hệ sinh thái SUNGO',
    accentColor: '#fbbf24',
    screenContent: `
      <rect x="0" y="10" width="210" height="58" rx="29" fill="#10b981" fill-opacity="0.18" stroke="#34d399" stroke-width="2" />
      <circle cx="34" cy="39" r="9" fill="#34d399" />
      <text x="58" y="48" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="700" fill="#6ee7b7">Trực tuyến</text>

      <rect x="650" y="10" width="342" height="58" rx="29" fill="url(#glassCard)" stroke="#fbbf24" stroke-width="2" />
      <text x="821" y="48" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="700" text-anchor="middle" fill="#fef08a">Quét Serial / QR</text>

      <rect x="416" y="120" width="160" height="160" rx="44" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="3" />
      <circle cx="496" cy="176" r="28" fill="#fbbf24" />
      <polygon points="440,246 552,246 534,202 458,202" fill="#0284c7" stroke="#fde047" stroke-width="4" />
      <text x="496" y="346" font-family="'Helvetica Neue', Arial, sans-serif" font-size="60" font-weight="900" letter-spacing="4" text-anchor="middle" fill="#ffffff"><tspan fill="#fbbf24">SUNGO</tspan> ERP</text>
      <text x="496" y="396" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="500" text-anchor="middle" fill="#94a3b8">Hệ thống Quản trị Năng lượng Thông minh</text>

      <rect x="16" y="454" width="960" height="1330" rx="56" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="64" y="526" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="800" letter-spacing="2" fill="#cbd5e1">ĐƠN VỊ LÀM VIỆC (WORKSPACE)</text>

      <rect x="56" y="556" width="280" height="128" rx="28" fill="#fbbf24" fill-opacity="0.22" stroke="#fbbf24" stroke-width="2.5" />
      <text x="196" y="614" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="800" text-anchor="middle" fill="#ffffff">SUNGO Tổng</text>
      <text x="196" y="654" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="600" text-anchor="middle" fill="#fde047">app.sungo.vn</text>

      <rect x="356" y="556" width="280" height="128" rx="28" fill="#0f172a" fill-opacity="0.65" stroke="#334155" stroke-width="2" />
      <text x="496" y="614" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#cbd5e1">Gia Lai</text>
      <text x="496" y="654" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="500" text-anchor="middle" fill="#94a3b8">gialai.sungo.vn</text>

      <rect x="656" y="556" width="280" height="128" rx="28" fill="#0f172a" fill-opacity="0.65" stroke="#334155" stroke-width="2" />
      <text x="796" y="614" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#cbd5e1">Buôn Ma Thuột</text>
      <text x="796" y="654" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="500" text-anchor="middle" fill="#94a3b8">bmt.sungo.vn</text>

      <text x="64" y="762" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="800" fill="#cbd5e1">TÊN ĐĂNG NHẬP</text>
      <rect x="56" y="786" width="880" height="104" rx="28" fill="#070c18" fill-opacity="0.72" stroke="#475569" stroke-width="2" />
      <text x="96" y="850" font-family="'Helvetica Neue', Arial, sans-serif" font-size="31" font-weight="700" fill="#f8fafc">giamdoc.kinhdoanh</text>

      <text x="64" y="956" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="800" fill="#cbd5e1">MẬT KHẨU</text>
      <rect x="56" y="980" width="880" height="104" rx="28" fill="#070c18" fill-opacity="0.72" stroke="#475569" stroke-width="2" />
      <text x="96" y="1046" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="800" fill="#f8fafc">••••••••••••</text>

      <rect x="56" y="1148" width="880" height="112" rx="32" fill="url(#ctaGold)" />
      <text x="496" y="1216" font-family="'Helvetica Neue', Arial, sans-serif" font-size="30" font-weight="900" letter-spacing="2" text-anchor="middle" fill="#090e1a">ĐĂNG NHẬP HỆ THỐNG</text>

      <rect x="56" y="1294" width="880" height="110" rx="32" fill="#10b981" fill-opacity="0.18" stroke="#34d399" stroke-width="2.5" />
      <text x="496" y="1360" font-family="'Helvetica Neue', Arial, sans-serif" font-size="29" font-weight="800" text-anchor="middle" fill="#6ee7b7">Đăng nhập Vân tay / Mã khóa (giamdoc.kinhdoanh)</text>

      <!-- Android Biometric Fingerprint Sheet -->
      <rect x="236" y="1460" width="520" height="256" rx="46" fill="#0f172a" fill-opacity="0.90" stroke="url(#glassRim)" stroke-width="2.5" />
      <circle cx="496" cy="1552" r="52" fill="#10b981" fill-opacity="0.16" stroke="#34d399" stroke-width="5" />
      <path d="M 474 1556 L 490 1572 L 522 1536" fill="none" stroke="#34d399" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" />
      <text x="496" y="1664" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#f8fafc">Xác Thực Vân Tay Thành Công</text>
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
      <rect x="0" y="0" width="992" height="114" rx="30" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="42" y="68" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#fbbf24">SUNGO <tspan fill="#ffffff">HỘI SỞ</tspan></text>
      <rect x="720" y="28" width="236" height="58" rx="29" fill="#0284c7" fill-opacity="0.32" stroke="#38bdf8" stroke-width="2" />
      <text x="838" y="66" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="800" text-anchor="middle" fill="#bae6fd">Tháng 12/2026</text>

      <rect x="0" y="142" width="480" height="242" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="38" y="198" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">DOANH THU THÁNG</text>
      <text x="38" y="278" font-family="'Helvetica Neue', Arial, sans-serif" font-size="52" font-weight="900" fill="#fbbf24">4,86 Tỷ</text>
      <text x="38" y="338" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#34d399">+24,5% so với kỳ trước</text>

      <rect x="512" y="142" width="480" height="242" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="550" y="198" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">LỢI NHUẬN RÒNG</text>
      <text x="550" y="278" font-family="'Helvetica Neue', Arial, sans-serif" font-size="52" font-weight="900" fill="#34d399">842 Tr</text>
      <text x="550" y="338" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#bae6fd">Đã khấu trừ giá vốn FIFO</text>

      <rect x="0" y="410" width="480" height="242" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="38" y="466" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">TỒN KHO TOÀN HỆ THỐNG</text>
      <text x="38" y="546" font-family="'Helvetica Neue', Arial, sans-serif" font-size="52" font-weight="900" fill="#38bdf8">6,15 Tỷ</text>
      <text x="38" y="606" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#cbd5e1">3 Kho: Thủ Đức • Gia Lai • BMT</text>

      <rect x="512" y="410" width="480" height="242" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="550" y="466" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#94a3b8">ĐƠN HÀNG ĐANG GIAO</text>
      <text x="550" y="546" font-family="'Helvetica Neue', Arial, sans-serif" font-size="52" font-weight="900" fill="#ffffff">38 Đơn</text>
      <text x="550" y="606" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#fde047">100% đối soát Serial QR</text>

      <rect x="0" y="684" width="992" height="530" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="46" y="752" font-family="'Helvetica Neue', Arial, sans-serif" font-size="30" font-weight="800" fill="#ffffff">Tăng Trưởng Doanh Số Theo Chi Nhánh</text>
      <rect x="86" y="970" width="94" height="190" rx="18" fill="#0284c7" />
      <rect x="236" y="915" width="94" height="245" rx="18" fill="#0284c7" />
      <rect x="386" y="870" width="94" height="290" rx="18" fill="#38bdf8" />
      <rect x="536" y="835" width="94" height="325" rx="18" fill="#38bdf8" />
      <rect x="686" y="800" width="94" height="360" rx="18" fill="#fbbf24" />
      <rect x="836" y="765" width="94" height="395" rx="18" fill="url(#ctaGold)" />

      <rect x="0" y="1244" width="992" height="556" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="46" y="1312" font-family="'Helvetica Neue', Arial, sans-serif" font-size="30" font-weight="800" fill="#ffffff">Vật Tư Điện Mặt Trời Chủ Lực</text>

      <rect x="36" y="1348" width="920" height="122" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="72" y="1402" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#f8fafc">Biến tần Hybrid Deye 12kW 3 Pha</text>
      <text x="72" y="1444" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="600" fill="#94a3b8">SKU: INV-DEYE-12K-SG04LP3 • Tồn sẵn: 46 máy</text>
      <text x="916" y="1420" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#34d399">Sẵn kho</text>

      <rect x="36" y="1492" width="920" height="122" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="72" y="1546" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#f8fafc">Tấm Pin Jinko Solar Tiger Neo 585W</text>
      <text x="72" y="1588" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="600" fill="#94a3b8">SKU: PV-JINKO-585N • Tồn sẵn: 1.240 tấm</text>
      <text x="916" y="1564" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#34d399">Sẵn kho</text>

      <rect x="36" y="1636" width="920" height="122" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="72" y="1690" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#f8fafc">Pin Lưu Trữ Lithium LiFePO4 14.3kWh</text>
      <text x="72" y="1732" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="600" fill="#94a3b8">SKU: BAT-LFP-51.2V280 • Tồn sẵn: 32 pack</text>
      <text x="916" y="1708" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#fbbf24">Luân chuyển</text>
    `
  },
  {
    file: '03-qr-serial-warehouse.png',
    badge: 'QUÉT MÃ VẠCH SIÊU TỐC',
    headline1: 'Quét Serial & Mã QR',
    headline2: 'Xuất Kho & Bảo Hành 1 Chạm',
    subline: 'Nhận diện siêu tốc Barcode 1D/2D tấm pin, biến tần ngay tại kho',
    accentColor: '#10b981',
    screenContent: `
      <rect x="0" y="14" width="186" height="72" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="93" y="60" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="700" text-anchor="middle" fill="#ffffff">Đóng</text>

      <rect x="246" y="14" width="500" height="72" rx="36" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="496" y="60" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="800" text-anchor="middle" fill="#f8fafc">Quét QR / Serial Thiết Bị</text>

      <rect x="806" y="14" width="186" height="72" rx="36" fill="url(#glassCard)" stroke="#fbbf24" stroke-width="2" />
      <text x="899" y="60" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="800" text-anchor="middle" fill="#fbbf24">Đèn Flash</text>

      <rect x="146" y="190" width="700" height="680" rx="68" fill="#ffffff" fill-opacity="0.04" stroke="#ffffff" stroke-opacity="0.28" stroke-width="3" />
      <path d="M 186 290 L 186 230 L 246 230" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />
      <path d="M 806 290 L 806 230 L 746 230" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />
      <path d="M 186 770 L 186 830 L 246 830" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />
      <path d="M 806 770 L 806 830 L 746 830" fill="none" stroke="#fbbf24" stroke-width="10" stroke-linecap="round" />

      <rect x="236" y="370" width="520" height="320" rx="28" fill="#f8fafc" />
      <text x="496" y="434" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="900" text-anchor="middle" fill="#0f172a">SUNGO SOLAR INVERTER</text>
      <g fill="#0f172a" transform="translate(286, 465)">
        <rect x="0" y="0" width="10" height="115" /><rect x="18" y="0" width="5" height="115" /><rect x="32" y="0" width="14" height="115" />
        <rect x="56" y="0" width="6" height="115" /><rect x="72" y="0" width="12" height="115" /><rect x="94" y="0" width="6" height="115" />
        <rect x="110" y="0" width="16" height="115" /><rect x="136" y="0" width="6" height="115" /><rect x="152" y="0" width="10" height="115" />
        <rect x="172" y="0" width="14" height="115" /><rect x="196" y="0" width="6" height="115" /><rect x="212" y="0" width="12" height="115" />
        <rect x="234" y="0" width="8" height="115" /><rect x="252" y="0" width="16" height="115" /><rect x="278" y="0" width="6" height="115" />
        <rect x="294" y="0" width="12" height="115" /><rect x="316" y="0" width="8" height="115" /><rect x="334" y="0" width="14" height="115" />
        <rect x="358" y="0" width="6" height="115" /><rect x="374" y="0" width="12" height="115" /><rect x="396" y="0" width="16" height="115" />
      </g>
      <text x="496" y="638" font-family="monospace" font-size="30" font-weight="900" text-anchor="middle" fill="#0f172a">SN: SG26-DEYE12K-889241</text>

      <line x1="186" y1="525" x2="806" y2="525" stroke="#34d399" stroke-width="5" />

      <rect x="16" y="940" width="960" height="840" rx="52" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <rect x="56" y="992" width="350" height="58" rx="29" fill="#10b981" fill-opacity="0.22" stroke="#34d399" stroke-width="2" />
      <text x="231" y="1030" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="800" text-anchor="middle" fill="#6ee7b7">ĐÃ KHỚP SERIAL KHO</text>

      <text x="56" y="1122" font-family="'Helvetica Neue', Arial, sans-serif" font-size="38" font-weight="900" fill="#ffffff">Lệnh Xuất Kho #PXK-2026-1084</text>
      <text x="56" y="1176" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="600" fill="#cbd5e1">Kho xuất: Kho Tổng Thủ Đức → Đại lý Điện Mặt Trời Gia Lai</text>

      <rect x="56" y="1226" width="880" height="220" rx="32" fill="#070c18" fill-opacity="0.72" stroke="#fbbf24" stroke-width="2" />
      <text x="92" y="1288" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#fde047">Biến tần Hybrid Deye 12kW 3 Pha Áp Thấp</text>
      <text x="92" y="1342" font-family="monospace" font-size="30" font-weight="800" fill="#34d399">Serial: SG26-DEYE12K-889241</text>
      <text x="92" y="1398" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="600" fill="#94a3b8">Kích hoạt bảo hành tự động: 60 Tháng chính hãng</text>

      <rect x="56" y="1510" width="880" height="118" rx="32" fill="url(#ctaGold)" />
      <text x="496" y="1580" font-family="'Helvetica Neue', Arial, sans-serif" font-size="30" font-weight="900" text-anchor="middle" fill="#090e1a">XÁC NHẬN XUẤT KHO &amp; IN TEM BẢO HÀNH</text>
    `
  },
  {
    file: '04-boq-pdf-gps.png',
    badge: 'BOQ • CHỨNG TỪ PDF • GPS',
    headline1: 'Báo Giá Điện Mặt Trời',
    headline2: 'In Ấn PDF & Chấm Công GPS',
    subline: 'Lập cấu hình Ongrid/Hybrid, xuất PDF sắc nét & chấm công công trình',
    accentColor: '#f59e0b',
    screenContent: `
      <rect x="0" y="10" width="992" height="1060" rx="46" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="48" y="82" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#fbbf24">BÁO GIÁ HỆ HYBRID 15kWp + LƯU TRỮ</text>
      <text x="48" y="128" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="600" fill="#cbd5e1">Mã BOQ: #BOQ-HYB-2026-092 • Khách hàng: Nhà máy Cà Phê BMT</text>

      <rect x="44" y="170" width="904" height="128" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="80" y="224" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="800" fill="#ffffff">26 × Tấm Pin Jinko Tiger Neo N-Type 585W</text>
      <text x="80" y="268" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" fill="#94a3b8">Hiệu suất 22.65% • Bảo hành vật lý 12 năm, hiệu suất 30 năm</text>

      <rect x="44" y="318" width="904" height="128" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="80" y="372" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="800" fill="#ffffff">01 × Biến Tần Hybrid Deye 15kW + 02 Pack Pin 14.3kWh</text>
      <text x="80" y="416" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" fill="#94a3b8">Chuyển mạch UPS &lt; 4ms • Giám sát sản lượng thông minh</text>

      <rect x="44" y="466" width="904" height="128" rx="26" fill="#070c18" fill-opacity="0.65" stroke="#334155" stroke-width="1.5" />
      <text x="80" y="520" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="800" fill="#ffffff">01 × Trọn Gói Tủ Điện Bảo Vệ, Khung Nhôm &amp; Thi Công</text>
      <text x="80" y="564" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" fill="#94a3b8">Nghiệm thu tiêu chuẩn kỹ thuật SUNGO Solar</text>

      <rect x="44" y="626" width="904" height="162" rx="30" fill="#fbbf24" fill-opacity="0.16" stroke="#fbbf24" stroke-width="2" />
      <text x="84" y="690" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="700" fill="#fde047">TỔNG GIÁ TRỊ TRỌN GÓI (ĐÃ GỒM VAT)</text>
      <text x="84" y="756" font-family="'Helvetica Neue', Arial, sans-serif" font-size="50" font-weight="900" fill="#ffffff">218.500.000 VNĐ</text>

      <rect x="44" y="828" width="436" height="112" rx="28" fill="url(#ctaGold)" />
      <text x="262" y="895" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="900" text-anchor="middle" fill="#090e1a">Xuất File PDF Gốc</text>

      <rect x="512" y="828" width="436" height="112" rx="28" fill="#0284c7" stroke="#7dd3fc" stroke-width="2" />
      <text x="730" y="895" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="middle" fill="#ffffff">In Wi-Fi / Gửi Zalo</text>

      <rect x="0" y="1110" width="992" height="690" rx="46" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="48" y="1184" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#34d399">● Chấm Công GPS Văn Phòng &amp; Công Trình</text>
      <text x="48" y="1236" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="600" fill="#cbd5e1">Xác thực tọa độ thực tế tại thời điểm bấm Chấm công</text>

      <rect x="44" y="1282" width="904" height="226" rx="32" fill="#070c18" fill-opacity="0.70" stroke="#34d399" stroke-width="2" />
      <text x="84" y="1348" font-family="'Helvetica Neue', Arial, sans-serif" font-size="29" font-weight="800" fill="#ffffff">Trụ sở SUNGO — TP. Thủ Đức, TP.HCM</text>
      <text x="84" y="1400" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="600" fill="#6ee7b7">Khoảng cách tâm chuẩn: 12m (Hợp lệ) • Ca Sáng 08:00</text>
      <text x="84" y="1454" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="500" fill="#94a3b8">Tự động tính công, phụ cấp công trình &amp; bảng lương HR</text>

      <rect x="44" y="1552" width="904" height="114" rx="32" fill="#10b981" stroke="#6ee7b7" stroke-width="2" />
      <text x="496" y="1620" font-family="'Helvetica Neue', Arial, sans-serif" font-size="31" font-weight="900" text-anchor="middle" fill="#052e16">ĐÃ GHI NHẬN CHẤM CÔNG VÀO CA</text>
    `
  }
];

const tabletScreens = [
  {
    file: '01-tablet-command-center.png',
    badge: 'SUNGO ERP TABLET • ĐA CHI NHÁNH',
    headline: 'Trung Tâm Điều Hành Tập Đoàn Đa Chi Nhánh',
    subline: 'Không gian rộng rãi cho Ban Giám Đốc, Kế Toán Trưởng & Điều Phối Kho Vận',
    accentColor: '#fbbf24',
    screenContent: `
      <rect x="0" y="0" width="380" height="2280" rx="38" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="38" y="76" font-family="'Helvetica Neue', Arial, sans-serif" font-size="38" font-weight="900" fill="#fbbf24">SUNGO <tspan fill="#ffffff">ERP</tspan></text>
      <rect x="22" y="118" width="336" height="68" rx="22" fill="#fbbf24" fill-opacity="0.22" stroke="#fbbf24" stroke-width="2" />
      <text x="44" y="161" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="800" fill="#ffffff">●  Tổng Quan Điều Hành</text>
      <text x="44" y="246" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Bán Hàng POS Chi Nhánh</text>
      <text x="44" y="322" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Báo Giá Kỹ Thuật BOQ</text>
      <text x="44" y="398" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Xuất Nhập Kho &amp; Serial</text>
      <text x="44" y="474" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Kế Toán Thuế &amp; Công Nợ</text>
      <text x="44" y="550" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Bảo Hành Điện Tử</text>
      <text x="44" y="626" font-family="'Helvetica Neue', Arial, sans-serif" font-size="22" font-weight="700" fill="#cbd5e1">●  Nhân Sự, KPI &amp; Lương</text>

      <g transform="translate(416, 0)">
        <rect x="0" y="0" width="1200" height="114" rx="32" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="42" y="70" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#ffffff">Holding Hub • Hợp Nhất Hội Sở + Gia Lai + BMT</text>

        <rect x="0" y="148" width="380" height="250" rx="34" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="34" y="206" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#94a3b8">DOANH THU HỢP NHẤT</text>
        <text x="34" y="294" font-family="'Helvetica Neue', Arial, sans-serif" font-size="56" font-weight="900" fill="#fbbf24">12,48 Tỷ</text>
        <text x="34" y="352" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#34d399">+31,2% Tăng trưởng Quý 4</text>

        <rect x="410" y="148" width="380" height="250" rx="34" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="444" y="206" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#94a3b8">GIÁ TRỊ TỒN KHO FIFO</text>
        <text x="444" y="294" font-family="'Helvetica Neue', Arial, sans-serif" font-size="56" font-weight="900" fill="#38bdf8">6,15 Tỷ</text>
        <text x="444" y="352" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#bae6fd">1.842 Mã Vật Tư Solar</text>

        <rect x="820" y="148" width="380" height="250" rx="34" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="854" y="206" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#94a3b8">QUỸ TIỀN MẶT &amp; NGÂN HÀNG</text>
        <text x="854" y="294" font-family="'Helvetica Neue', Arial, sans-serif" font-size="56" font-weight="900" fill="#34d399">3,92 Tỷ</text>
        <text x="854" y="352" font-family="'Helvetica Neue', Arial, sans-serif" font-size="23" font-weight="700" fill="#cbd5e1">Đối soát sao kê tự động</text>

        <rect x="0" y="434" width="1200" height="720" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="48" y="508" font-family="'Helvetica Neue', Arial, sans-serif" font-size="32" font-weight="800" fill="#ffffff">Biểu Đồ Dòng Tiền &amp; Lợi Nhuận Thực Tế 12 Tháng</text>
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

        <rect x="0" y="1190" width="1200" height="1090" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
        <text x="48" y="1264" font-family="'Helvetica Neue', Arial, sans-serif" font-size="32" font-weight="800" fill="#ffffff">Đơn Hàng &amp; Lệnh Điều Phối Kho Thời Gian Thực</text>
        <rect x="44" y="1310" width="1112" height="140" rx="26" fill="#070c18" fill-opacity="0.7" stroke="#334155" stroke-width="1.5" />
        <text x="80" y="1372" font-family="'Helvetica Neue', Arial, sans-serif" font-size="29" font-weight="800" fill="#fde047">#DH-2026-4821 • Combo Hybrid 12kW + 14.3kWh Lithium</text>
        <text x="80" y="1418" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" fill="#cbd5e1">Khách hàng: Công ty Xây lắp Điện Tây Nguyên • Giá trị: 164.800.000 đ</text>

        <rect x="44" y="1480" width="1112" height="140" rx="26" fill="#070c18" fill-opacity="0.7" stroke="#334155" stroke-width="1.5" />
        <text x="80" y="1542" font-family="'Helvetica Neue', Arial, sans-serif" font-size="29" font-weight="800" fill="#38bdf8">#DH-2026-4820 • 60 Tấm Pin Jinko Solar 585W N-Type</text>
        <text x="80" y="1588" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" fill="#cbd5e1">Kho xuất: SUNGO Gia Lai • Đã quét đủ Serial bảo hành • 118.200.000 đ</text>
      </g>
    `
  },
  {
    file: '02-tablet-pos-scanner.png',
    badge: 'BRANCH POS & BARCODE SCANNER',
    headline: 'Bán Hàng POS Tại Quầy & Quét Mã Vạch Tức Thời',
    subline: 'Tự động áp khung giá Đại lý / Thợ lắp đặt / Bán lẻ và kiểm tra hạn mức công nợ',
    accentColor: '#38bdf8',
    screenContent: `
      <rect x="0" y="0" width="1020" height="2280" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2" />
      <text x="44" y="76" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#ffffff">Danh Mục Vật Tư Điện Mặt Trời (Kho Chi Nhánh)</text>

      <rect x="40" y="116" width="940" height="90" rx="26" fill="#070c18" fill-opacity="0.75" stroke="#38bdf8" stroke-width="2" />
      <text x="80" y="172" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="600" fill="#94a3b8">Tìm tên vật tư, SKU hoặc chạm Camera quét QR...</text>

      <rect x="40" y="244" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="72" y="316" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Inverter Deye 6kW Hybrid</text>
      <text x="72" y="362" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: INV-DEYE-6K-SG04</text>
      <text x="72" y="454" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">21.500.000 đ</text>
      <text x="72" y="532" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 28 máy</text>

      <rect x="528" y="244" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="560" y="316" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Pin Jinko Tiger Neo 585W</text>
      <text x="560" y="362" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: PV-JINKO-585N</text>
      <text x="560" y="454" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">1.970.000 đ</text>
      <text x="560" y="532" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 520 tấm</text>

      <rect x="40" y="636" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="72" y="708" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Pin Lưu Trữ LFP 51.2V 100Ah</text>
      <text x="72" y="754" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: BAT-SUNGO-5K12</text>
      <text x="72" y="846" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">19.800.000 đ</text>
      <text x="72" y="924" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 19 pack</text>

      <rect x="528" y="636" width="452" height="360" rx="30" fill="#070c18" fill-opacity="0.68" stroke="#475569" stroke-width="1.5" />
      <text x="560" y="708" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" fill="#ffffff">Tủ Điện Solar Hybrid 6kW</text>
      <text x="560" y="754" font-family="monospace" font-size="23" font-weight="700" fill="#94a3b8">SKU: CAB-HYB-6KW</text>
      <text x="560" y="846" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">2.850.000 đ</text>
      <text x="560" y="924" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#34d399">Tồn sẵn: 34 bộ</text>

      <rect x="1056" y="0" width="560" height="2280" rx="40" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="1096" y="76" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#fbbf24">Giỏ Hàng POS (Đại Lý Cấp 1)</text>

      <rect x="1088" y="120" width="496" height="140" rx="24" fill="#070c18" fill-opacity="0.7" />
      <text x="1116" y="176" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="800" fill="#ffffff">01 × Inverter Deye 6kW Hybrid</text>
      <text x="1116" y="226" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="700" fill="#fde047">21.500.000 đ</text>

      <rect x="1088" y="280" width="496" height="140" rx="24" fill="#070c18" fill-opacity="0.7" />
      <text x="1116" y="336" font-family="'Helvetica Neue', Arial, sans-serif" font-size="26" font-weight="800" fill="#ffffff">12 × Pin Jinko Tiger Neo 585W</text>
      <text x="1116" y="386" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="700" fill="#fde047">23.640.000 đ</text>

      <rect x="1088" y="1820" width="496" height="180" rx="28" fill="#fbbf24" fill-opacity="0.16" stroke="#fbbf24" stroke-width="2" />
      <text x="1120" y="1886" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="700" fill="#fde047">TỔNG THANH TOÁN</text>
      <text x="1120" y="1962" font-family="'Helvetica Neue', Arial, sans-serif" font-size="48" font-weight="900" fill="#ffffff">45.140.000 đ</text>

      <rect x="1088" y="2040" width="496" height="120" rx="30" fill="url(#ctaGold)" />
      <text x="1336" y="2112" font-family="'Helvetica Neue', Arial, sans-serif" font-size="29" font-weight="900" text-anchor="middle" fill="#090e1a">CHỐT ĐƠN &amp; IN PHIẾU GIAO HÀNG</text>
    `
  },
  {
    file: '03-tablet-warehouse-serial.png',
    badge: 'WMS • SERIAL TRACEABILITY',
    headline: 'Điều Phối Xuất Nhập Kho & Truy Xuất Serial Chính Xác',
    subline: 'Phân luồng kho xuất đa chi nhánh, quét Serial nối tiếp và lưu ảnh chứng từ giao hàng',
    accentColor: '#10b981',
    screenContent: `
      <rect x="0" y="0" width="1616" height="2280" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="56" y="86" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" fill="#ffffff">Thực Xuất Kho &amp; Gán Serial Bảo Hành — Đơn #DH-2026-4821</text>
      <text x="56" y="142" font-family="'Helvetica Neue', Arial, sans-serif" font-size="27" font-weight="600" fill="#6ee7b7">● Chốt chỉ định kho: Kho Tổng Thủ Đức • Trạng thái: Đang soạn hàng &amp; quét Serial</text>

      <rect x="56" y="200" width="1504" height="240" rx="32" fill="#070c18" fill-opacity="0.72" stroke="#34d399" stroke-width="2" />
      <text x="96" y="268" font-family="'Helvetica Neue', Arial, sans-serif" font-size="32" font-weight="800" fill="#ffffff">1. Biến tần Hybrid Deye 12kW 3 Pha (SL: 02 Máy)</text>
      <rect x="96" y="304" width="1160" height="94" rx="22" fill="#0f172a" stroke="#475569" stroke-width="2" />
      <text x="132" y="362" font-family="monospace" font-size="29" font-weight="800" fill="#34d399">SG26-DEYE12K-889241, SG26-DEYE12K-889245</text>
      <rect x="1280" y="304" width="240" height="94" rx="22" fill="url(#ctaGold)" />
      <text x="1400" y="362" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="900" text-anchor="middle" fill="#090e1a">Quét Tiếp</text>

      <rect x="56" y="476" width="1504" height="240" rx="32" fill="#070c18" fill-opacity="0.72" stroke="#34d399" stroke-width="2" />
      <text x="96" y="544" font-family="'Helvetica Neue', Arial, sans-serif" font-size="32" font-weight="800" fill="#ffffff">2. Pin Lưu Trữ Lithium LiFePO4 51.2V 280Ah (SL: 01 Pack)</text>
      <rect x="96" y="580" width="1160" height="94" rx="22" fill="#0f172a" stroke="#475569" stroke-width="2" />
      <text x="132" y="638" font-family="monospace" font-size="29" font-weight="800" fill="#34d399">SG26-BAT14K-330192</text>
      <rect x="1280" y="580" width="240" height="94" rx="22" fill="url(#ctaGold)" />
      <text x="1400" y="638" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="900" text-anchor="middle" fill="#090e1a">Quét QR</text>

      <rect x="56" y="2010" width="1504" height="136" rx="36" fill="#10b981" stroke="#6ee7b7" stroke-width="2.5" />
      <text x="808" y="2092" font-family="'Helvetica Neue', Arial, sans-serif" font-size="36" font-weight="900" text-anchor="middle" fill="#052e16">HOÀN TẤT XUẤT KHO, TRỪ TỒN FIFO &amp; KÍCH HOẠT BẢO HÀNH</text>
    `
  },
  {
    file: '04-tablet-boq-pdf.png',
    badge: 'SOLAR BOQ & CHỨNG TỪ PDF',
    headline: 'Thiết Kế Cấu Hình BOQ & Xem Chứng Từ PDF Chuẩn Gốc',
    subline: 'Hỗ trợ trọn bộ Ongrid, Hybrid, Độc lập Offgrid & Bơm Năng Lượng Mặt Trời',
    accentColor: '#f59e0b',
    screenContent: `
      <rect x="0" y="0" width="1616" height="2280" rx="42" fill="url(#glassCard)" stroke="url(#glassRim)" stroke-width="2.5" />
      <text x="56" y="88" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" fill="#fbbf24">Cấu Hình Báo Giá Kỹ Thuật BOQ — Hệ Thống Hybrid 20kWp</text>

      <rect x="56" y="146" width="1504" height="1540" rx="32" fill="#f8fafc" />
      <text x="110" y="238" font-family="'Helvetica Neue', Arial, sans-serif" font-size="38" font-weight="900" fill="#0f172a">CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO</text>
      <text x="110" y="286" font-family="'Helvetica Neue', Arial, sans-serif" font-size="24" font-weight="600" fill="#475569">419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM • MST: 0315614349</text>
      <line x1="110" y1="324" x2="1506" y2="324" stroke="#f59e0b" stroke-width="5" />

      <text x="808" y="406" font-family="'Helvetica Neue', Arial, sans-serif" font-size="42" font-weight="900" text-anchor="middle" fill="#0f172a">BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI LƯU TRỮ</text>
      <rect x="110" y="460" width="1396" height="84" rx="14" fill="#0f172a" />
      <text x="148" y="514" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="800" fill="#fbbf24">HẠNG MỤC VẬT TƯ CHÍNH HÃNG</text>
      <text x="1468" y="514" font-family="'Helvetica Neue', Arial, sans-serif" font-size="25" font-weight="800" text-anchor="end" fill="#fbbf24">THÀNH TIỀN</text>

      <text x="148" y="616" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="700" fill="#0f172a">1. Tấm pin mặt trời Jinko Solar Tiger Neo 585W N-Type (36 Tấm)</text>
      <text x="1468" y="616" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">70.920.000 đ</text>

      <text x="148" y="706" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="700" fill="#0f172a">2. Biến tần Hybrid Deye 20kW 3 Pha Áp Cao Chính Hãng (01 Máy)</text>
      <text x="1468" y="706" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">56.500.000 đ</text>

      <text x="148" y="796" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="700" fill="#0f172a">3. Tổ hợp Pin Lưu Trữ Lithium High-Voltage 30.72kWh (01 Hệ)</text>
      <text x="1468" y="796" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">112.000.000 đ</text>

      <text x="148" y="886" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="700" fill="#0f172a">4. Tủ điện bảo vệ AC/DC, Khung giàn nhôm Anode &amp; Nhân công lắp đặt</text>
      <text x="1468" y="886" font-family="'Helvetica Neue', Arial, sans-serif" font-size="28" font-weight="800" text-anchor="end" fill="#0f172a">34.580.000 đ</text>

      <rect x="110" y="980" width="1396" height="120" rx="20" fill="#fef3c7" stroke="#f59e0b" stroke-width="3" />
      <text x="148" y="1054" font-family="'Helvetica Neue', Arial, sans-serif" font-size="34" font-weight="900" fill="#92400e">TỔNG CỘNG ĐẦU TƯ TRỌN GÓI</text>
      <text x="1468" y="1054" font-family="'Helvetica Neue', Arial, sans-serif" font-size="40" font-weight="900" text-anchor="end" fill="#b45309">274.000.000 VNĐ</text>

      <rect x="56" y="2020" width="730" height="132" rx="34" fill="url(#ctaGold)" />
      <text x="421" y="2098" font-family="'Helvetica Neue', Arial, sans-serif" font-size="33" font-weight="900" text-anchor="middle" fill="#090e1a">In Wi-Fi / Xuất PDF Chuẩn Gốc</text>

      <rect x="830" y="2020" width="730" height="132" rx="34" fill="#0284c7" stroke="#7dd3fc" stroke-width="2.5" />
      <text x="1195" y="2098" font-family="'Helvetica Neue', Arial, sans-serif" font-size="33" font-weight="800" text-anchor="middle" fill="#ffffff">Gửi Link Ký Báo Giá Điện Tử</text>
    `
  }
];

async function generateAndroidAssets() {
  // 1. Play Store 512x512 Hi-Res Icon (32-bit PNG)
  const playIconPath = path.join(playAssetsDir, 'icon-512.png');
  await sharp(Buffer.from(svgFullIcon1024))
    .resize(512, 512)
    .ensureAlpha()
    .png({ compressionLevel: 9 })
    .toFile(playIconPath);
  console.log('✔ Play Store Icon (512x512):', playIconPath);

  // 2. Android Mipmap Adaptive & Legacy Launcher Icons
  const mipmaps = [
    { dir: 'mipmap-mdpi', legacy: 48, fg: 108 },
    { dir: 'mipmap-hdpi', legacy: 72, fg: 162 },
    { dir: 'mipmap-xhdpi', legacy: 96, fg: 216 },
    { dir: 'mipmap-xxhdpi', legacy: 144, fg: 324 },
    { dir: 'mipmap-xxxhdpi', legacy: 192, fg: 432 }
  ];

  for (const m of mipmaps) {
    const outDir = path.join(androidResDir, m.dir);
    fs.mkdirSync(outDir, { recursive: true });

    // Rounded square legacy ic_launcher.png
    const r = Math.round(m.legacy * 0.22);
    const sqMask = Buffer.from(
      `<svg width="${m.legacy}" height="${m.legacy}"><rect x="0" y="0" width="${m.legacy}" height="${m.legacy}" rx="${r}" fill="#fff"/></svg>`
    );
    const baseSquare = await sharp(Buffer.from(svgFullIcon1024))
      .resize(m.legacy, m.legacy)
      .ensureAlpha()
      .toBuffer();

    await sharp(baseSquare)
      .composite([{ input: sqMask, blend: 'dest-in' }])
      .png({ compressionLevel: 9 })
      .toFile(path.join(outDir, 'ic_launcher.png'));

    // Circular ic_launcher_round.png
    const half = m.legacy / 2;
    const roundMask = Buffer.from(
      `<svg width="${m.legacy}" height="${m.legacy}"><circle cx="${half}" cy="${half}" r="${half}" fill="#fff"/></svg>`
    );
    await sharp(baseSquare)
      .composite([{ input: roundMask, blend: 'dest-in' }])
      .png({ compressionLevel: 9 })
      .toFile(path.join(outDir, 'ic_launcher_round.png'));

    // Adaptive ic_launcher_foreground.png (transparent RGBA)
    await sharp(Buffer.from(svgAdaptiveForeground432))
      .resize(m.fg, m.fg)
      .ensureAlpha()
      .png({ compressionLevel: 9 })
      .toFile(path.join(outDir, 'ic_launcher_foreground.png'));

    console.log(`✔ Android ${m.dir}: ${m.legacy}px launcher + ${m.fg}px adaptive foreground`);
  }

  // 3. All 11 Android Splash Screens
  const splashes = [
    { rel: 'drawable/splash.png', w: 480, h: 800 },
    { rel: 'drawable-port-mdpi/splash.png', w: 320, h: 480 },
    { rel: 'drawable-port-hdpi/splash.png', w: 480, h: 800 },
    { rel: 'drawable-port-xhdpi/splash.png', w: 720, h: 1280 },
    { rel: 'drawable-port-xxhdpi/splash.png', w: 960, h: 1600 },
    { rel: 'drawable-port-xxxhdpi/splash.png', w: 1280, h: 1920 },
    { rel: 'drawable-land-mdpi/splash.png', w: 480, h: 320 },
    { rel: 'drawable-land-hdpi/splash.png', w: 800, h: 480 },
    { rel: 'drawable-land-xhdpi/splash.png', w: 1280, h: 720 },
    { rel: 'drawable-land-xxhdpi/splash.png', w: 1600, h: 960 },
    { rel: 'drawable-land-xxxhdpi/splash.png', w: 1920, h: 1280 }
  ];

  for (const sp of splashes) {
    const outPath = path.join(androidResDir, sp.rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await sharp(Buffer.from(buildSplashSvg(sp.w, sp.h)))
      .resize(sp.w, sp.h)
      .flatten({ background: '#090e1a' })
      .removeAlpha()
      .png({ compressionLevel: 9 })
      .toFile(outPath);
    console.log(`✔ Android Splash (${sp.w}x${sp.h}): ${sp.rel}`);
  }

  // 4. Play Store Feature Graphic (1024x500)
  const featurePath = path.join(playAssetsDir, 'feature-graphic-1024x500.png');
  await sharp(Buffer.from(svgFeatureGraphic1024x500))
    .resize(1024, 500)
    .flatten({ background: '#040711' })
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toFile(featurePath);
  console.log('✔ Play Store Feature Graphic (1024x500):', featurePath);

  // 5. Play Store Phone Screenshots (1080x1920 — 9:16)
  for (const s of phoneScreens) {
    const outPath = path.join(phoneShotsDir, s.file);
    await sharp(Buffer.from(buildAndroidPhoneFrame(s)))
      .resize(1080, 1920)
      .flatten({ background: '#040710' })
      .removeAlpha()
      .png({ compressionLevel: 9 })
      .toFile(outPath);
    console.log('✔ Play Store Phone Screenshot (1080x1920):', outPath);
  }

  // 6. Play Store Tablet Screenshots (1600x2560 — 10:16)
  for (const s of tabletScreens) {
    const outPath = path.join(tabletShotsDir, s.file);
    await sharp(Buffer.from(buildAndroidTabletFrame(s)))
      .resize(1600, 2560)
      .flatten({ background: '#040710' })
      .removeAlpha()
      .png({ compressionLevel: 9 })
      .toFile(outPath);
    console.log('✔ Play Store Tablet Screenshot (1600x2560):', outPath);
  }
}

generateAndroidAssets().catch((err) => {
  console.error('Failed to generate Android & Play Store assets:', err);
  process.exit(1);
});
