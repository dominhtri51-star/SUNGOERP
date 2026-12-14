const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const iconsDir = path.join(__dirname, '..', 'public', 'icons');
if (!fs.existsSync(iconsDir)) {
  fs.mkdirSync(iconsDir, { recursive: true });
}

// Apple Liquid Glass PWA Icon (Rounded Squircle for Web Favicon / PWA)
const svgStandard = `
<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#112240" />
      <stop offset="50%" stop-color="#0d182e" />
      <stop offset="100%" stop-color="#070c18" />
    </linearGradient>
    <radialGradient id="cAmber" cx="34%" cy="28%" r="52%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.34" />
      <stop offset="100%" stop-color="#070c18" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="cCyan" cx="72%" cy="68%" r="54%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.30" />
      <stop offset="100%" stop-color="#070c18" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="gPlate" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.18" />
      <stop offset="45%" stop-color="#ffffff" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.10" />
    </linearGradient>
    <linearGradient id="gRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.55" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#fbbf24" stop-opacity="0.36" />
    </linearGradient>
    <linearGradient id="gSheen" x1="0%" y1="0%" x2="70%" y2="70%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.24" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.03" />
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="goldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
    <linearGradient id="sunGrad" x1="20%" y1="0%" x2="80%" y2="100%">
      <stop offset="0%" stop-color="#fef9c3" />
      <stop offset="45%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#ea580c" />
    </linearGradient>
    <linearGradient id="panelGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.90" />
      <stop offset="100%" stop-color="#0c4a6e" stop-opacity="0.95" />
    </linearGradient>
    <clipPath id="outerClip">
      <rect width="512" height="512" rx="108" />
    </clipPath>
    <clipPath id="innerClip">
      <rect x="48" y="44" width="416" height="316" rx="84" />
    </clipPath>
  </defs>

  <g clip-path="url(#outerClip)">
    <rect width="512" height="512" fill="url(#bgGrad)" />
    <rect width="512" height="512" fill="url(#cAmber)" />
    <rect width="512" height="512" fill="url(#cCyan)" />
    <rect x="2" y="2" width="508" height="508" rx="106" fill="none" stroke="url(#gRim)" stroke-width="3" />

    <rect x="48" y="44" width="416" height="316" rx="84" fill="url(#gPlate)" stroke="url(#gRim)" stroke-width="2" />
    <path clip-path="url(#innerClip)" d="M 48 44 L 464 44 L 464 132 C 340 160 180 138 48 186 Z" fill="url(#gSheen)" />

    <g transform="translate(256, 149)">
      <circle cx="0" cy="0" r="62" fill="#fbbf24" fill-opacity="0.16" />
      <circle cx="0" cy="0" r="48" fill="url(#sunGrad)" />
      <ellipse cx="-12" cy="-18" rx="22" ry="10" transform="rotate(-24 -12 -18)" fill="#ffffff" fill-opacity="0.42" />
      <line x1="0" y1="-65" x2="0" y2="-79" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="46" y1="-46" x2="56" y2="-56" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="65" y1="0" x2="79" y2="0" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="-46" y1="-46" x2="-56" y2="-56" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
      <line x1="-65" y1="0" x2="-79" y2="0" stroke="#fef08a" stroke-width="7" stroke-linecap="round" />
    </g>

    <g transform="translate(256, 237)">
      <polygon points="-129,69 129,69 101,-34 -101,-34" fill="url(#panelGrad)" stroke="#fef08a" stroke-width="5" stroke-linejoin="round" />
      <polygon points="-98,-31 21,-31 -37,66 -125,66" fill="#ffffff" fill-opacity="0.14" />
      <line x1="-51" y1="-34" x2="-65" y2="69" stroke="#bae6fd" stroke-width="2.8" />
      <line x1="0" y1="-34" x2="0" y2="69" stroke="#fde047" stroke-width="3.2" />
      <line x1="51" y1="-34" x2="65" y2="69" stroke="#bae6fd" stroke-width="2.8" />
      <line x1="-109" y1="-2" x2="109" y2="-2" stroke="#bae6fd" stroke-width="2.2" />
      <line x1="-119" y1="32" x2="119" y2="32" stroke="#bae6fd" stroke-width="2.5" />
      <polygon points="-27,70 27,70 38,89 -38,89" fill="#1e293b" stroke="#fbbf24" stroke-width="2.8" stroke-linejoin="round" />
    </g>

    <text x="256" y="419" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="47" font-weight="900" letter-spacing="6" text-anchor="middle" fill="url(#goldGrad)">SUNGO</text>
    <text x="256" y="453" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif" font-size="18" font-weight="800" letter-spacing="8" text-anchor="middle" fill="#e2e8f0">ERP SOLAR</text>
  </g>
</svg>
`;

// Maskable full-bleed Liquid Glass icon (no outer rounded corners so OS masks cleanly)
const svgMaskable = svgStandard
  .replace('<g clip-path="url(#outerClip)">', '<g>')
  .replace('<rect x="2" y="2" width="508" height="508" rx="106" fill="none" stroke="url(#gRim)" stroke-width="3" />', '');

async function buildIcons() {
  console.log('Generating Liquid Glass PWA Icons...');
  fs.writeFileSync(path.join(iconsDir, 'icon.svg'), svgStandard.trim());

  await sharp(Buffer.from(svgStandard))
    .resize(512, 512)
    .png()
    .toFile(path.join(iconsDir, 'icon-512.png'));
  console.log('✔ Generated icon-512.png');

  await sharp(Buffer.from(svgStandard))
    .resize(192, 192)
    .png()
    .toFile(path.join(iconsDir, 'icon-192.png'));
  console.log('✔ Generated icon-192.png');

  await sharp(Buffer.from(svgMaskable))
    .resize(180, 180)
    .flatten({ background: '#070c18' })
    .removeAlpha()
    .png()
    .toFile(path.join(iconsDir, 'apple-touch-icon.png'));
  console.log('✔ Generated apple-touch-icon.png');

  await sharp(Buffer.from(svgMaskable))
    .resize(512, 512)
    .flatten({ background: '#070c18' })
    .removeAlpha()
    .png()
    .toFile(path.join(iconsDir, 'icon-maskable-512.png'));
  console.log('✔ Generated icon-maskable-512.png');

  console.log('All Liquid Glass PWA icons generated successfully!');
}

buildIcons().catch(err => {
  console.error('Error generating icons:', err);
  process.exit(1);
});
