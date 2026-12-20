const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');

const rootDir = path.resolve(__dirname, '..');

function readPlistJson(relPath) {
    const absPath = path.join(rootDir, relPath);
    const jsonRaw = execFileSync('plutil', ['-convert', 'json', '-o', '-', absPath], { encoding: 'utf8' });
    return JSON.parse(jsonRaw);
}

test('Info.plist meets Apple App Store Connect v1.0 submission & Quick Actions requirements', () => {
    const info = readPlistJson('ios/App/App/Info.plist');

    assert.equal(info.ITSAppUsesNonExemptEncryption, false, 'Must declare ITSAppUsesNonExemptEncryption=false');
    assert.ok(Array.isArray(info.UIRequiredDeviceCapabilities) && info.UIRequiredDeviceCapabilities.includes('arm64'));
    assert.ok(!info.UIRequiredDeviceCapabilities.includes('armv7'), 'Must not include deprecated armv7');

    // v1.1 enables voip + audio background modes backed by native PushKit + CallKit + WebRTC
    assert.deepEqual(info.UIBackgroundModes, ['remote-notification', 'voip', 'audio']);

    // Home Screen Quick Actions (Guideline 4.2 Native UX integration)
    assert.ok(Array.isArray(info.UIApplicationShortcutItems) && info.UIApplicationShortcutItems.length >= 3);
    const shortcutTypes = info.UIApplicationShortcutItems.map(i => i.UIApplicationShortcutItemType);
    assert.ok(shortcutTypes.includes('vn.sungo.erp.action.scan'));
    assert.ok(shortcutTypes.includes('vn.sungo.erp.action.checkin'));
    assert.ok(shortcutTypes.includes('vn.sungo.erp.action.pos'));

    const requiredUsageKeys = [
        'NSCameraUsageDescription',
        'NSPhotoLibraryUsageDescription',
        'NSPhotoLibraryAddUsageDescription',
        'NSLocationWhenInUseUsageDescription',
        'NSMicrophoneUsageDescription',
        'NSSpeechRecognitionUsageDescription',
        'NSFaceIDUsageDescription'
    ];
    for (const k of requiredUsageKeys) {
        assert.ok(typeof info[k] === 'string' && info[k].trim().length >= 20, `Missing or too short ${k}`);
    }
});

test('iOS 26 Liquid Glass AppIcons (Default, Dark, Tinted) and Splash are opaque RGB without alpha channel', async () => {
    const appIconDir = path.join(rootDir, 'ios/App/App/Assets.xcassets/AppIcon.appiconset');
    const contents = JSON.parse(fs.readFileSync(path.join(appIconDir, 'Contents.json'), 'utf8'));
    assert.equal(contents.images.length, 3, 'Must declare Default, Dark, and Tinted iOS 18/26 AppIcons');

    for (const fname of ['AppIcon-512@2x.png', 'AppIcon-Dark-512@2x.png', 'AppIcon-Tinted-512@2x.png']) {
        const iconPath = path.join(appIconDir, fname);
        assert.ok(fs.existsSync(iconPath), `Missing ${fname}`);
        const meta = await sharp(iconPath).metadata();
        assert.equal(meta.width, 1024);
        assert.equal(meta.height, 1024);
        assert.equal(meta.hasAlpha, false, `${fname} must not have an alpha channel (avoids ITMS-90717)`);
    }

    const defaultIconPath = path.join(appIconDir, 'AppIcon-512@2x.png');
    const { data: iconCorner } = await sharp(defaultIconPath).extract({ left: 2, top: 2, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    assert.ok(iconCorner[0] < 40 && iconCorner[1] < 50 && iconCorner[2] < 80, 'AppIcon corner must be dark navy brand background');

    const splashPath = path.join(rootDir, 'ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732.png');
    const splashMeta = await sharp(splashPath).metadata();
    assert.equal(splashMeta.width, 2732);
    assert.equal(splashMeta.height, 2732);
    assert.equal(splashMeta.hasAlpha, false);

    const launchSb = fs.readFileSync(path.join(rootDir, 'ios/App/App/Base.lproj/LaunchScreen.storyboard'), 'utf8');
    assert.match(launchSb, /appearance="dark"/);
    assert.doesNotMatch(launchSb, /systemBackgroundColor/);
});

test('App Store Connect screenshots exist with exact iPhone 6.9" and iPad 13" specs and are excluded from IPA bundle', async () => {
    const iphoneShots = fs.readdirSync(path.join(rootDir, 'appstore-assets/screenshots/iphone-6.9')).filter(f => f.endsWith('.png'));
    const ipadShots = fs.readdirSync(path.join(rootDir, 'appstore-assets/screenshots/ipad-13')).filter(f => f.endsWith('.png'));

    assert.ok(iphoneShots.length >= 4, 'Must provide at least 4 iPhone 6.9" screenshots');
    assert.ok(ipadShots.length >= 4, 'Must provide at least 4 iPad 13" screenshots');

    for (const f of iphoneShots) {
        const meta = await sharp(path.join(rootDir, 'appstore-assets/screenshots/iphone-6.9', f)).metadata();
        assert.equal(meta.width, 1320);
        assert.equal(meta.height, 2868);
        assert.equal(meta.hasAlpha, false);
    }
    for (const f of ipadShots) {
        const meta = await sharp(path.join(rootDir, 'appstore-assets/screenshots/ipad-13', f)).metadata();
        assert.equal(meta.width, 2064);
        assert.equal(meta.height, 2752);
        assert.equal(meta.hasAlpha, false);
    }
    assert.ok(!fs.existsSync(path.join(rootDir, 'ios/App/App/public/appstore-assets')), 'Marketing screenshots must not bloat IPA bundle');
});

test('PrivacyInfo.xcprivacy declares Required Reason APIs, AudioData, and No Tracking', () => {
    const privacy = readPlistJson('ios/App/App/PrivacyInfo.xcprivacy');
    assert.equal(privacy.NSPrivacyTracking, false);
    assert.deepEqual(privacy.NSPrivacyTrackingDomains, []);

    const collected = (privacy.NSPrivacyCollectedDataTypes || []).map(x => x.NSPrivacyCollectedDataType);
    assert.ok(collected.includes('NSPrivacyCollectedDataTypeAudioData'));

    const apiTypes = new Map(
        (privacy.NSPrivacyAccessedAPITypes || []).map(item => [
            item.NSPrivacyAccessedAPIType,
            item.NSPrivacyAccessedAPITypeReasons
        ])
    );
    assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategoryUserDefaults'), ['CA92.1']);
    assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategoryFileTimestamp'), ['C617.1']);
    assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategorySystemBootTime'), ['35F9.1']);
    assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategoryDiskSpace'), ['E174.1']);

    const pbx = fs.readFileSync(path.join(rootDir, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
    assert.match(pbx, /PrivacyInfo\.xcprivacy in Resources/);
    assert.match(pbx, /CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/);
});

test('Synced iOS bundle contains Liquid Glass ios-shell, multi-company sync & Public Support URL exists', () => {
    const iosPublic = path.join(rootDir, 'ios/App/App/public');
    for (const f of ['index.html', 'offline.html', 'privacy.html', 'shell.css', 'shell.js']) {
        assert.ok(fs.existsSync(path.join(iosPublic, f)), `Missing ${f} in synced ios/App/App/public`);
    }
    assert.ok(!fs.existsSync(path.join(iosPublic, 'uploads')), 'Must not bundle public/uploads into IPA');
    assert.ok(!fs.existsSync(path.join(iosPublic, 'sungo-fb-extension-v2')), 'Must not bundle Chrome extension into IPA');

    const syncedShellJs = fs.readFileSync(path.join(iosPublic, 'shell.js'), 'utf8');
    assert.match(syncedShellJs, /is_holding_admin/);
    assert.match(syncedShellJs, /companyCode/);

    assert.ok(fs.existsSync(path.join(rootDir, 'public/support-erp.html')), 'Must provide public Support URL page');
    const serverJs = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    assert.match(serverJs, /support-erp\.html/);
});

test('Native Swift sources provide Liquid Glass Dock, QuickLook PDF, Speech, CallKit/PushKit WebRTC, Logout Guard & iPad Popover safety', () => {
    const appDelegate = fs.readFileSync(path.join(rootDir, 'ios/App/App/AppDelegate.swift'), 'utf8');
    const sceneDelegate = fs.readFileSync(path.join(rootDir, 'ios/App/App/SceneDelegate.swift'), 'utf8');
    const voipManager = fs.readFileSync(path.join(rootDir, 'ios/App/App/SungoVoIPManager.swift'), 'utf8');
    const webrtcEngine = fs.readFileSync(path.join(rootDir, 'ios/App/App/SungoNativeWebRTCEngine.swift'), 'utf8');
    const pbx = fs.readFileSync(path.join(rootDir, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');

    assert.match(appDelegate, /SungoVoIPManager\.shared\.start\(\)/);
    assert.match(voipManager, /\bimport\s+CallKit\b/);
    assert.match(voipManager, /\bimport\s+PushKit\b/);
    assert.match(voipManager, /reportNewIncomingCall/);
    assert.match(webrtcEngine, /\bimport\s+WebRTC\b/);
    assert.match(webrtcEngine, /useManualAudio\s*=\s*true/);
    assert.match(pbx, /SungoVoIPManager\.swift in Sources/);
    assert.match(pbx, /SungoNativeWebRTCEngine\.swift in Sources/);
    assert.match(pbx, /WebRTC in Frameworks/);
    assert.match(sceneDelegate, /\bimport\s+QuickLook\b/);
    assert.match(sceneDelegate, /\bimport\s+Speech\b/);
    assert.match(sceneDelegate, /registerPluginInstance\(SungoNativePlugin\(\)\)/);
    assert.match(sceneDelegate, /SungoLiquidGlassDock/);
    assert.match(sceneDelegate, /systemUltraThinMaterialDark/);
    assert.match(sceneDelegate, /SungoQuickLookController/);
    assert.match(sceneDelegate, /previewBase64File/);
    assert.match(sceneDelegate, /requestMediaCapturePermissionFor/);
    assert.match(sceneDelegate, /SFSpeechRecognizer/);
    assert.match(sceneDelegate, /sungo_active_company/);
    assert.match(sceneDelegate, /p !== '\/index\.html'/);
    assert.match(sceneDelegate, /popoverPresentationController/);
});

test('ERP frontend modules integrate window.SungoIOS native capabilities, clean logout and mobile back navigation', () => {
    const warrantyHtml = fs.readFileSync(path.join(rootDir, 'public/warranty.html'), 'utf8');
    const baohanhHtml = fs.readFileSync(path.join(rootDir, 'public/baohanh.html'), 'utf8');
    const posHtml = fs.readFileSync(path.join(rootDir, 'public/modules/branch-pos.html'), 'utf8');
    const wmsOutHtml = fs.readFileSync(path.join(rootDir, 'public/modules/warehouse-out.html'), 'utf8');
    const wmsInHtml = fs.readFileSync(path.join(rootDir, 'public/modules/warehouse-in.html'), 'utf8');
    const warrantyListHtml = fs.readFileSync(path.join(rootDir, 'public/modules/warranty-list.html'), 'utf8');
    const aiJs = fs.readFileSync(path.join(rootDir, 'public/js/ai-assistant.js'), 'utf8');
    const appJs = fs.readFileSync(path.join(rootDir, 'public/js/app.js'), 'utf8');

    assert.match(warrantyHtml, /handleReturnToErp/);
    assert.doesNotMatch(warrantyHtml, /href="\/dashboard\.html"\s+class="hidden md:flex/);
    assert.match(warrantyHtml, /window\.SungoIOS\.scanBarcode/);
    assert.equal(warrantyHtml, baohanhHtml, 'warranty.html and baohanh.html must stay identical');

    assert.match(posHtml, /window\.SungoIOS\.scanBarcode/);
    assert.match(wmsOutHtml, /window\.SungoIOS\.scanBarcode/);
    assert.match(wmsInHtml, /window\.SungoIOS\.scanBarcode/);
    assert.match(warrantyListHtml, /window\.SungoIOS\.scanBarcode/);
    assert.match(aiJs, /window\.SungoIOS\.recognizeSpeech/);
    assert.match(appJs, /window\.SungoIOS\.returnToShell/);
});

test('GitHub Actions workflow, Fastlane metadata & Reviewer script target Xcode 26 cleanly', () => {
    const wf = fs.readFileSync(path.join(rootDir, '.github/workflows/testflight.yml'), 'utf8');
    const fastfile = fs.readFileSync(path.join(rootDir, 'ios/App/fastlane/Fastfile'), 'utf8');
    assert.match(wf, /runs-on:\s*macos-26/);
    assert.match(wf, /APPLE_TEAM_ID/);
    assert.match(fastfile, /fastlane_tmp_keychain/);
    assert.match(fastfile, /metadata_path:/);

    for (const rel of [
        'ios/App/fastlane/metadata/vi/name.txt',
        'ios/App/fastlane/metadata/vi/subtitle.txt',
        'ios/App/fastlane/metadata/vi/description.txt',
        'ios/App/fastlane/metadata/vi/privacy_url.txt',
        'ios/App/fastlane/metadata/vi/support_url.txt',
        'ios/App/fastlane/metadata/review_information/notes.txt',
        'scripts/provision-appstore-reviewer.js'
    ]) {
        assert.ok(fs.existsSync(path.join(rootDir, rel)), `Missing ${rel}`);
    }

    const subtitle = fs.readFileSync(path.join(rootDir, 'ios/App/fastlane/metadata/vi/subtitle.txt'), 'utf8').trim();
    const keywords = fs.readFileSync(path.join(rootDir, 'ios/App/fastlane/metadata/vi/keywords.txt'), 'utf8').trim();
    assert.ok(subtitle.length <= 30, `App Store subtitle must be <= 30 chars (got ${subtitle.length})`);
    assert.ok(keywords.length <= 100, `App Store keywords must be <= 100 chars (got ${keywords.length})`);

    const dashHtml = fs.readFileSync(path.join(rootDir, 'public/dashboard.html'), 'utf8');
    const launcherJs = fs.readFileSync(path.join(rootDir, 'public/js/launcher.js'), 'utf8');
    assert.match(dashHtml, /#mobile-bottom-nav[\s\S]*?safe-area-inset-bottom/);
    assert.match(launcherJs, /data-act="privacy"/);
});
