const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const root = path.join(__dirname, '..');

test('AndroidManifest.xml complies with Google Play 2026 policies', () => {
  const manifest = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
    'utf8'
  );
  assert.equal(manifest.includes('android.permission.CALL_PHONE'), false, 'Must not declare high-risk CALL_PHONE');
  assert.ok(manifest.includes('android.permission.USE_FULL_SCREEN_INTENT'), 'Required for real-time VoIP full-screen incoming calls (Calling declaration)');
  assert.equal(manifest.includes('android.permission.BLUETOOTH'), false, 'Must not declare unused BLUETOOTH');
  assert.ok(manifest.includes('android:allowBackup="false"'));
  assert.ok(manifest.includes('android:usesCleartextTraffic="false"'));
  assert.ok(manifest.includes('android.permission.CAMERA'));
  assert.ok(manifest.includes('android.permission.ACCESS_FINE_LOCATION'));
  assert.ok(manifest.includes('android.permission.POST_NOTIFICATIONS'));
  assert.ok(manifest.includes('SungoFirebaseMessagingService'));
  assert.ok(manifest.includes('IncomingCallActivity'));
  assert.ok(manifest.includes('android.hardware.camera" android:required="false"'));
  assert.ok(manifest.includes('android.hardware.location.gps" android:required="false"'));
});

test('Android native Java sources & Gradle release signing are wired', () => {
  const mainAct = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'vn', 'sungo', 'erp', 'MainActivity.java'),
    'utf8'
  );
  const plugin = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'vn', 'sungo', 'erp', 'SungoNativePlugin.java'),
    'utf8'
  );
  const gradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf8');
  const vars = fs.readFileSync(path.join(root, 'android', 'variables.gradle'), 'utf8');

  assert.ok(mainAct.includes('registerPlugin(SungoNativePlugin.class)'));
  assert.ok(mainAct.includes('autoResumeStoredSessionOnLaunch'));
  assert.ok(mainAct.includes('SungoAndroidHost'));
  const notifier = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'java', 'vn', 'sungo', 'erp', 'SungoCallNotifier.java'),
    'utf8'
  );
  assert.ok(notifier.includes('setFullScreenIntent(fullScreenPi, true)'));
  assert.ok(notifier.includes('CallStyle.forIncomingCall'));
  assert.ok(notifier.includes('sungo_calls_v3'));
  assert.ok(mainAct.includes('BarcodeDetector'));
  assert.ok(mainAct.includes('printHtmlDocument'));
  assert.ok(plugin.includes('AES/GCM/NoPadding'));
  assert.ok(plugin.includes('AndroidKeyStore'));
  assert.ok(plugin.includes('createConfirmDeviceCredentialIntent'));
  assert.ok(gradle.includes('ANDROID_KEYSTORE_PATH'));
  assert.ok(gradle.includes('signingConfigs.release'));
  assert.ok(vars.includes('targetSdkVersion = 36'));
});

test('Capacitor synced clean internal-only login shell to Android assets & locked origin', () => {
  const syncedHtml = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'assets', 'public', 'index.html'),
    'utf8'
  );
  const syncedJs = fs.readFileSync(
    path.join(root, 'android', 'app', 'src', 'main', 'assets', 'public', 'shell.js'),
    'utf8'
  );
  const webLoginHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const capCfg = JSON.parse(fs.readFileSync(path.join(root, 'capacitor.config.json'), 'utf8'));

  assert.ok(syncedJs.includes('androidBiometric'));
  assert.ok(syncedJs.includes("const LOCKED_ORIGIN = 'https://app.sungo.vn';"));
  assert.ok(syncedJs.includes('!isExplicitLogout && status.hasActiveSession'));
  assert.deepEqual(capCfg.server.allowNavigation, ['app.sungo.vn']);

  // Must NOT expose branch/workspace pickers, custom domain inputs, pre-login QR scanner, or public warranty/support links
  for (const forbidden of ['branch-grid', 'custom-origin-input', 'btn-quick-scan', 'btn-open-warranty', 'btn-open-support', 'gialai.sungo.vn', 'bmt.sungo.vn']) {
    assert.equal(syncedHtml.includes(forbidden), false, `Mobile login shell must not contain ${forbidden}`);
  }
  for (const forbidden of ['/warranty', '/support', '/privacy-erp', 'login-company-badge', 'ai-assistant.js', 'rolePermissions']) {
    assert.equal(webLoginHtml.includes(forbidden), false, `Web login page must not expose ${forbidden}`);
  }
});

test('Android launcher icons, splashes & Play Store graphics meet exact Google Play dimensions', async () => {
  const checks = [
    ['playstore-assets/icon-512.png', 512, 512],
    ['playstore-assets/feature-graphic-1024x500.png', 1024, 500],
    ['playstore-assets/screenshots/phone/01-android-biometric-login.png', 1080, 1920],
    ['playstore-assets/screenshots/phone/02-executive-dashboard.png', 1080, 1920],
    ['playstore-assets/screenshots/phone/03-qr-serial-warehouse.png', 1080, 1920],
    ['playstore-assets/screenshots/phone/04-boq-pdf-gps.png', 1080, 1920],
    ['playstore-assets/screenshots/tablet/01-tablet-command-center.png', 1600, 2560],
    ['playstore-assets/screenshots/tablet/02-tablet-pos-scanner.png', 1600, 2560],
    ['playstore-assets/screenshots/tablet/03-tablet-warehouse-serial.png', 1600, 2560],
    ['playstore-assets/screenshots/tablet/04-tablet-boq-pdf.png', 1600, 2560],
    ['android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 192, 192],
    ['android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png', 432, 432],
    ['android/app/src/main/res/drawable-port-xxxhdpi/splash.png', 1280, 1920],
    ['android/app/src/main/res/drawable-land-xxxhdpi/splash.png', 1920, 1280]
  ];

  for (const [rel, w, h] of checks) {
    const meta = await sharp(path.join(root, rel)).metadata();
    assert.equal(meta.width, w, `${rel} width`);
    assert.equal(meta.height, h, `${rel} height`);
    if (rel.includes('screenshots/')) {
      assert.ok(meta.height <= meta.width * 2 && meta.width <= meta.height * 2, `${rel} aspect ratio <= 2:1`);
    }
  }

  const genScript = fs.readFileSync(path.join(root, 'scripts', 'generate-android-assets.js'), 'utf8');
  for (const forbidden of ['Face ID', 'AirPrint', 'QuickLook', 'iPhone', 'iPad', 'AVFoundation']) {
    assert.equal(genScript.includes(forbidden), false, `Must not mention ${forbidden} in Play Store graphics`);
  }
});
