const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const appIconDir = path.join(__dirname, '..', 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
const splashDir = path.join(__dirname, '..', 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');

// 1. DEFAULT / LIGHT LIQUID GLASS APP ICON (1024x1024, Opaque RGB)
const svgAppIconLiquidGlass = `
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

  <!-- Opaque Full-Bleed Canvas -->
  <rect width="1024" height="1024" fill="url(#lgBase)" />
  <rect width="1024" height="1024" fill="url(#causticAmber)" />
  <rect width="1024" height="1024" fill="url(#causticCyan)" />

  <!-- Inner Floating Liquid Glass Card -->
  <rect x="96" y="88" width="832" height="632" rx="168" fill="url(#glassPlate)" stroke="url(#glassBorder)" stroke-width="4" />
  <!-- Top Specular Glass Arc (Clipped cleanly inside rx=168 glass lens) -->
  <path clip-path="url(#plateClip)" d="M 96 88 L 928 88 L 928 265 C 680 320 360 278 96 375 Z" fill="url(#specularSheen)" />

  <!-- Sun & Glass Halo -->
  <g transform="translate(512, 298)">
    <circle cx="0" cy="0" r="126" fill="#fbbf24" fill-opacity="0.16" />
    <circle cx="0" cy="0" r="96" fill="url(#sunOrb)" />
    <!-- Glass specular crescent on sun -->
    <ellipse cx="-24" cy="-36" rx="46" ry="22" transform="rotate(-24 -24 -36)" fill="#ffffff" fill-opacity="0.42" />
    <line x1="0" y1="-130" x2="0" y2="-158" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="92" y1="-92" x2="112" y2="-112" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="130" y1="0" x2="158" y2="0" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="-92" y1="-92" x2="-112" y2="-112" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
    <line x1="-130" y1="0" x2="-158" y2="0" stroke="#fef08a" stroke-width="14" stroke-linecap="round" />
  </g>

  <!-- Translucent Glass Solar Panel Array -->
  <g transform="translate(512, 474)">
    <polygon points="-258,138 258,138 202,-68 -202,-68" fill="url(#panelGlass)" stroke="#fef08a" stroke-width="10" stroke-linejoin="round" />
    <!-- Glass reflection diagonal across solar cells -->
    <polygon points="-196,-62 42,-62 -74,132 -250,132" fill="#ffffff" fill-opacity="0.14" />
    <line x1="-102" y1="-68" x2="-130" y2="138" stroke="#bae6fd" stroke-opacity="0.78" stroke-width="5.5" />
    <line x1="0" y1="-68" x2="0" y2="138" stroke="#fde047" stroke-width="6.5" />
    <line x1="102" y1="-68" x2="130" y2="138" stroke="#bae6fd" stroke-opacity="0.78" stroke-width="5.5" />
    <line x1="-218" y1="-4" x2="218" y2="-4" stroke="#bae6fd" stroke-opacity="0.72" stroke-width="4.5" />
    <line x1="-238" y1="64" x2="238" y2="64" stroke="#bae6fd" stroke-opacity="0.78" stroke-width="5" />
    <polygon points="-54,140 54,140 76,178 -76,178" fill="#1e293b" fill-opacity="0.85" stroke="#fbbf24" stroke-width="5.5" stroke-linejoin="round" />
  </g>

  <!-- Crisp Brand Typography -->
  <text x="512" y="838" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="94" font-weight="900" letter-spacing="12" text-anchor="middle" fill="url(#goldWord)">SUNGO</text>
  <text x="512" y="906" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="36" font-weight="800" letter-spacing="16" text-anchor="middle" fill="#e2e8f0">ERP SOLAR</text>
</svg>
`;

// 2. DARK MODE LIQUID GLASS APP ICON (iOS 18 / iOS 26 Dark Home Screen, Opaque RGB)
const svgAppIconDark = `
<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="darkBg" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#1c1d22" />
      <stop offset="100%" stop-color="#08090d" />
    </linearGradient>
    <radialGradient id="darkGlow" cx="50%" cy="40%" r="48%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.22" />
      <stop offset="65%" stop-color="#0284c7" stop-opacity="0.10" />
      <stop offset="100%" stop-color="#08090d" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="darkGlassPlate" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.11" />
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0.03" />
    </linearGradient>
    <linearGradient id="darkRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.38" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.08" />
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.28" />
    </linearGradient>
    <linearGradient id="darkSun" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="50%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#d97706" />
    </linearGradient>
    <linearGradient id="darkPanel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#0369a1" />
    </linearGradient>
  </defs>

  <rect width="1024" height="1024" fill="url(#darkBg)" />
  <rect width="1024" height="1024" fill="url(#darkGlow)" />

  <rect x="96" y="88" width="832" height="632" rx="168" fill="url(#darkGlassPlate)" stroke="url(#darkRim)" stroke-width="3.5" />

  <g transform="translate(512, 298)">
    <circle cx="0" cy="0" r="122" fill="#fbbf24" fill-opacity="0.14" />
    <circle cx="0" cy="0" r="96" fill="url(#darkSun)" />
    <ellipse cx="-24" cy="-36" rx="44" ry="20" transform="rotate(-24 -24 -36)" fill="#ffffff" fill-opacity="0.38" />
    <line x1="0" y1="-130" x2="0" y2="-158" stroke="#fde047" stroke-width="14" stroke-linecap="round" />
    <line x1="92" y1="-92" x2="112" y2="-112" stroke="#fde047" stroke-width="14" stroke-linecap="round" />
    <line x1="130" y1="0" x2="158" y2="0" stroke="#fde047" stroke-width="14" stroke-linecap="round" />
    <line x1="-92" y1="-92" x2="-112" y2="-112" stroke="#fde047" stroke-width="14" stroke-linecap="round" />
    <line x1="-130" y1="0" x2="-158" y2="0" stroke="#fde047" stroke-width="14" stroke-linecap="round" />
  </g>

  <g transform="translate(512, 474)">
    <polygon points="-258,138 258,138 202,-68 -202,-68" fill="url(#darkPanel)" stroke="#fbbf24" stroke-width="10" stroke-linejoin="round" />
    <polygon points="-196,-62 42,-62 -74,132 -250,132" fill="#ffffff" fill-opacity="0.12" />
    <line x1="-102" y1="-68" x2="-130" y2="138" stroke="#7dd3fc" stroke-width="5.5" />
    <line x1="0" y1="-68" x2="0" y2="138" stroke="#fde047" stroke-width="6.5" />
    <line x1="102" y1="-68" x2="130" y2="138" stroke="#7dd3fc" stroke-width="5.5" />
    <line x1="-218" y1="-4" x2="218" y2="-4" stroke="#7dd3fc" stroke-width="4.5" />
    <line x1="-238" y1="64" x2="238" y2="64" stroke="#7dd3fc" stroke-width="5" />
    <polygon points="-54,140 54,140 76,178 -76,178" fill="#18181b" stroke="#fbbf24" stroke-width="5.5" stroke-linejoin="round" />
  </g>

  <text x="512" y="838" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="94" font-weight="900" letter-spacing="12" text-anchor="middle" fill="#fbbf24">SUNGO</text>
  <text x="512" y="906" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="36" font-weight="800" letter-spacing="16" text-anchor="middle" fill="#a1a1aa">ERP SOLAR</text>
</svg>
`;

// 3. TINTED / CLEAR LIQUID GLASS MONOCHROME ICON (iOS 18 / iOS 26 Tinted Home Screen, Grayscale Luminance)
const svgAppIconTinted = `
<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="tintPlate" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#3f3f46" />
      <stop offset="100%" stop-color="#18181b" />
    </linearGradient>
    <linearGradient id="tintSun" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" />
      <stop offset="100%" stop-color="#a1a1aa" />
    </linearGradient>
    <linearGradient id="tintPanel" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#d4d4d8" />
      <stop offset="100%" stop-color="#52525b" />
    </linearGradient>
  </defs>

  <rect width="1024" height="1024" fill="#000000" />
  <rect x="96" y="88" width="832" height="632" rx="168" fill="url(#tintPlate)" stroke="#71717a" stroke-width="4" />

  <g transform="translate(512, 298)">
    <circle cx="0" cy="0" r="96" fill="url(#tintSun)" />
    <line x1="0" y1="-130" x2="0" y2="-158" stroke="#ffffff" stroke-width="14" stroke-linecap="round" />
    <line x1="92" y1="-92" x2="112" y2="-112" stroke="#ffffff" stroke-width="14" stroke-linecap="round" />
    <line x1="130" y1="0" x2="158" y2="0" stroke="#ffffff" stroke-width="14" stroke-linecap="round" />
    <line x1="-92" y1="-92" x2="-112" y2="-112" stroke="#ffffff" stroke-width="14" stroke-linecap="round" />
    <line x1="-130" y1="0" x2="-158" y2="0" stroke="#ffffff" stroke-width="14" stroke-linecap="round" />
  </g>

  <g transform="translate(512, 474)">
    <polygon points="-258,138 258,138 202,-68 -202,-68" fill="url(#tintPanel)" stroke="#ffffff" stroke-width="10" stroke-linejoin="round" />
    <line x1="-102" y1="-68" x2="-130" y2="138" stroke="#18181b" stroke-width="6" />
    <line x1="0" y1="-68" x2="0" y2="138" stroke="#ffffff" stroke-width="7" />
    <line x1="102" y1="-68" x2="130" y2="138" stroke="#18181b" stroke-width="6" />
    <line x1="-218" y1="-4" x2="218" y2="-4" stroke="#18181b" stroke-width="5" />
    <line x1="-238" y1="64" x2="238" y2="64" stroke="#18181b" stroke-width="5.5" />
    <polygon points="-54,140 54,140 76,178 -76,178" fill="#71717a" stroke="#e4e4e7" stroke-width="5" stroke-linejoin="round" />
  </g>

  <text x="512" y="838" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="94" font-weight="900" letter-spacing="12" text-anchor="middle" fill="#ffffff">SUNGO</text>
  <text x="512" y="906" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="36" font-weight="800" letter-spacing="16" text-anchor="middle" fill="#a1a1aa">ERP SOLAR</text>
</svg>
`;

// 4. 2732x2732 UNIVERSAL LIQUID GLASS LAUNCH SPLASH
const svgSplash2732 = `
<svg width="2732" height="2732" viewBox="0 0 2732 2732" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="spAmber" cx="46%" cy="45%" r="22%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#090e1a" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="spCyan" cx="55%" cy="52%" r="24%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.18" />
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

  <rect width="2732" height="2732" fill="#090e1a" />
  <rect width="2732" height="2732" fill="url(#spAmber)" />
  <rect width="2732" height="2732" fill="url(#spCyan)" />

  <g transform="translate(1366, 1320)">
    <!-- Liquid Glass Lens Card -->
    <rect x="-176" y="-226" width="352" height="352" rx="84" fill="url(#spGlass)" stroke="url(#spRim)" stroke-width="2.5" />
    <path d="M -130 -224 L 130 -224 C 158 -224 174 -206 174 -178 L 174 -110 C 60 -80 -60 -100 -174 -55 L -174 -178 C -174 -206 -158 -224 -130 -224 Z" fill="#ffffff" fill-opacity="0.10" />

    <!-- Sun -->
    <g transform="translate(0, -110)">
      <circle cx="0" cy="0" r="46" fill="url(#spSun)" />
      <ellipse cx="-11" cy="-16" rx="20" ry="9" transform="rotate(-24 -11 -16)" fill="#ffffff" fill-opacity="0.4" />
      <line x1="0" y1="-62" x2="0" y2="-76" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="44" y1="-44" x2="55" y2="-55" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="62" y1="0" x2="76" y2="0" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="-44" y1="-44" x2="-55" y2="-55" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="-62" y1="0" x2="-76" y2="0" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
    </g>

    <!-- Solar Panel -->
    <g transform="translate(0, -24)">
      <polygon points="-118,66 118,66 92,-30 -92,-30" fill="url(#spPanel)" stroke="#fef08a" stroke-width="5.5" stroke-linejoin="round" />
      <polygon points="-88,-27 18,-27 -34,63 -114,63" fill="#ffffff" fill-opacity="0.14" />
      <line x1="-46" y1="-30" x2="-58" y2="66" stroke="#bae6fd" stroke-width="2.8" />
      <line x1="0" y1="-30" x2="0" y2="66" stroke="#fde047" stroke-width="3.4" />
      <line x1="46" y1="-30" x2="58" y2="66" stroke="#bae6fd" stroke-width="2.8" />
      <line x1="-99" y1="-2" x2="99" y2="-2" stroke="#bae6fd" stroke-width="2.4" />
      <line x1="-108" y1="30" x2="108" y2="30" stroke="#bae6fd" stroke-width="2.6" />
      <polygon points="-26,68 26,68 38,86 -38,86" fill="#1e293b" stroke="#fbbf24" stroke-width="2.8" stroke-linejoin="round" />
    </g>

    <!-- Brand Title -->
    <text x="0" y="196" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="56" font-weight="900" letter-spacing="8" text-anchor="middle" fill="url(#spGold)">SUNGO ERP</text>
    <text x="0" y="240" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="21" font-weight="700" letter-spacing="6" text-anchor="middle" fill="#cbd5e1">SMART SOLAR ENTERPRISE</text>
  </g>
</svg>
`;

async function renderOpaqueIcon(svg, bgHex, outPath) {
  await sharp(Buffer.from(svg))
    .resize(1024, 1024)
    .flatten({ background: bgHex })
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toFile(outPath);
}

async function generateIosAssets() {
  const lightPath = path.join(appIconDir, 'AppIcon-512@2x.png');
  const darkPath = path.join(appIconDir, 'AppIcon-Dark-512@2x.png');
  const tintedPath = path.join(appIconDir, 'AppIcon-Tinted-512@2x.png');

  await renderOpaqueIcon(svgAppIconLiquidGlass, '#070c18', lightPath);
  console.log('✔ Generated Liquid Glass AppIcon (Default):', lightPath);

  await renderOpaqueIcon(svgAppIconDark, '#08090d', darkPath);
  console.log('✔ Generated Liquid Glass AppIcon (Dark Mode):', darkPath);

  await renderOpaqueIcon(svgAppIconTinted, '#000000', tintedPath);
  console.log('✔ Generated Liquid Glass AppIcon (Tinted Monochrome):', tintedPath);

  const splashBuf = await sharp(Buffer.from(svgSplash2732))
    .resize(2732, 2732)
    .flatten({ background: '#090e1a' })
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toBuffer();

  for (const fname of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    const outPath = path.join(splashDir, fname);
    fs.writeFileSync(outPath, splashBuf);
    console.log('✔ Generated Liquid Glass Splash (2732x2732):', outPath);
  }
}

generateIosAssets().catch(err => {
  console.error('Failed to generate iOS assets:', err);
  process.exit(1);
});
