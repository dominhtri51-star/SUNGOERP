/**
 * Bảo đảm khoá ngữ âm ở TRÌNH DUYỆT và ở MÁY CHỦ luôn giống nhau.
 * Hai bản được viết riêng (một chạy trong Node, một chạy trong trình duyệt);
 * nếu lệch nhau thì giao diện và máy chủ sẽ sửa câu nói khác nhau.
 * Chạy: node --test tests/voice-parity.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../services/voice-dictionary.service');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ai-assistant.js'), 'utf8');

/** Cắt nguyên văn một hàm trong file giao diện, dựa trên dấu ngoặc nhọn cân bằng */
function extract(name) {
    const head = 'function ' + name + '(str) {';
    const i = src.indexOf(head);
    assert.ok(i >= 0, 'không tìm thấy hàm ' + name);
    let depth = 0, j = i + head.length - 1;
    for (; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') { depth--; if (depth === 0) break; }
    }
    return src.slice(i, j + 1);
}

const browser = new Function(
    extract('stripTonesVoice') + '\n' +
    extract('exactNormVoice') + '\n' +
    extract('phoneticKeyVoice') + '\n' +
    'return { stripTonesVoice, exactNormVoice, phoneticKeyVoice };'
)();

const SAMPLES = [
    'Lumentree', 'lemon tree', 'lumen tri', 'lumentri', 'lung linh chi',
    'Deye', 'đay e', 'đê e', 'Solis', 'sô lít', 'Sunpeace', 'sun pít',
    'Solpump', 'son pum', 'Voltique', 'vôn tích', 'Senergy', 'se nơ gi',
    'Sunways', 'sun quay', 'Anern', 'a nơn', 'Chint', 'chin', 'Cergy',
    'Cadivi', 'ca di vi', 'Omlika', 'Sinovo', 'Anderson', 'an đơ sơn',
    'Apess', 'a pét', 'apes', 'Jinko', 'jin cô', 'Sungrow', 'sun gâu',
    'Luxpower', 'lúc pao quơ', 'yk6000', 'yk500', '6.6kw', '15.3kwh',
    'GS04', 'SUN-12K-SG04LP3', 'Xinpz', 'Jaixi', 'Genix', 'Daly', 'JBD'
];

test('Khoá ngữ âm khớp nhau giữa máy chủ và trình duyệt', () => {
    const lech = [];
    for (const s of SAMPLES) {
        const a = V.vnPhoneticKey(s);
        const b = browser.phoneticKeyVoice(s);
        if (a !== b) lech.push(s + ': máy chủ="' + a + '" trình duyệt="' + b + '"');
    }
    assert.strictEqual(lech.length, 0, 'lệch khoá ngữ âm:\n  ' + lech.join('\n  '));
});

test('Chuẩn hoá chặt khớp nhau giữa máy chủ và trình duyệt', () => {
    const lech = [];
    for (const s of SAMPLES) {
        const a = V.exactNorm(s);
        const b = browser.exactNormVoice(s);
        if (a !== b) lech.push(s + ': "' + a + '" vs "' + b + '"');
    }
    assert.strictEqual(lech.length, 0, 'lệch chuẩn hoá:\n  ' + lech.join('\n  '));
});

test('Giao diện KHÔNG còn danh sách thương hiệu viết cứng', () => {
    assert.ok(!src.includes('lung\\s+linh'), 'vẫn còn regex cứng cho Lumentree');
    assert.ok(!src.includes('Growatt'), 'vẫn còn regex cứng cho Growatt');
    assert.ok(src.includes('loadVoiceDictionary'), 'phải tải từ điển từ máy chủ');
});

test('Giao diện KHÔNG còn luật tự chia 10 công suất', () => {
    assert.ok(!src.includes("'6.6kW'"), 'vẫn còn luật tự đổi sang 6.6kW');
    assert.ok(!src.includes("'5.5kW'"), 'vẫn còn luật tự đổi sang 5.5kW');
    assert.ok(!src.includes("'15.3kWh'"), 'vẫn còn luật tự đổi sang 15.3kWh');
});
