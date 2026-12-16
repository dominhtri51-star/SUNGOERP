(function () {
  'use strict';

  // Khóa cứng duy nhất máy chủ nội bộ tập trung SUNGO ERP (chống giả mạo / chuyển hướng máy chủ)
  const LOCKED_ORIGIN = 'https://app.sungo.vn';
  const STORAGE_LAST_USER_KEY = 'sungo_ios_last_username';

  // Xóa mọi cấu hình chọn máy chủ chi nhánh cũ còn sót lại trên thiết bị
  try { localStorage.removeItem('sungo_ios_selected_origin'); } catch (_) {}

  const cardEl = document.querySelector('.card');
  const alertBox = document.getElementById('alert-box');
  const loginForm = document.getElementById('login-form');
  const usernameInput = document.getElementById('username');
  const passwordInput = document.getElementById('password');
  const biometricRow = document.getElementById('biometric-row');
  const chkBiometric = document.getElementById('chk-biometric');
  const biometricLabelText = document.getElementById('biometric-label-text');
  const btnSubmit = document.getElementById('btn-submit');
  const btnFaceId = document.getElementById('btn-faceid');
  const btnFaceIdText = document.getElementById('btn-faceid-text');

  const SUBMIT_DEFAULT_HTML =
    '<span>Đăng Nhập Vào Hệ Thống</span>' +
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';

  let biometricMeta = { available: false, biometryType: 'faceId', hasSavedCredentials: false };

  function getNative() {
    return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative
      ? window.Capacitor.Plugins.SungoNative
      : null;
  }

  function showAlert(msg, type) {
    alertBox.textContent = msg;
    alertBox.className = 'alert-box ' + (type === 'info' ? 'alert-info' : 'alert-error');
    alertBox.classList.remove('hidden');
  }

  function hideAlert() {
    alertBox.classList.add('hidden');
  }

  const savedUser = localStorage.getItem(STORAGE_LAST_USER_KEY);
  if (savedUser) usernameInput.value = savedUser;

  window.addEventListener('pageshow', () => {
    passwordInput.value = '';
  });

  function buildErpSessionPayload(u, token, defaultCompany) {
    const defComp = String(defaultCompany || u.active_company_code || 'HQ').toUpperCase();
    return {
      id: u.id,
      username: u.username || '',
      role: u.role,
      hq_role: u.hq_role || u.role,
      is_holding_admin: Boolean(u.is_holding_admin),
      active_company_code: defComp,
      name: u.full_name || u.name || u.username || '',
      avatar: '👤',
      empId: u.emp_id || null,
      custom_modules: Array.isArray(u.custom_modules) ? u.custom_modules : [],
      primary_warehouse_id: u.primary_warehouse_id || null,
      allowed_warehouses: Array.isArray(u.allowed_warehouses) ? u.allowed_warehouses : [],
      token: token || '',
      avatar_url: u.avatar_url || null,
      signature_url: u.signature_url || null
    };
  }

  async function initBiometrics() {
    const native = getNative();
    if (!native || !native.getBiometricStatus) return;
    const params = new URLSearchParams(window.location.search);
    const isExplicitLogout = params.get('logged_out') === '1';

    try {
      const status = await native.getBiometricStatus();
      biometricMeta = status || biometricMeta;

      // 1. GIỮ ĐĂNG NHẬP TỰ ĐỘNG (giống Zalo / Messenger):
      // Nếu người dùng KHÔNG bấm Đăng xuất và máy đang có phiên hợp lệ -> vào thẳng ERP ngay,
      // bất kể thiết bị có bật khóa màn hình / vân tay hay không!
      if (!isExplicitLogout && status.hasActiveSession && native.resumeActiveSession && navigator.onLine !== false) {
        if (cardEl) cardEl.style.opacity = '0';
        const resumed = await native.resumeActiveSession();
        if (resumed && resumed.resumed) return;
        if (cardEl) cardEl.style.opacity = '1';
      }

      let bioName = 'Face ID';
      if (status.biometryType === 'touchId') bioName = 'Touch ID';
      else if (status.biometryType === 'androidBiometric') bioName = 'Vân tay / Mã khóa';

      if (!status.available) {
        chkBiometric.checked = false;
        biometricRow.classList.add('hidden');
        return;
      }

      biometricLabelText.textContent = 'Lưu mở khóa nhanh bằng ' + bioName;
      biometricRow.classList.remove('hidden');

      if (status.savedUsername && !usernameInput.value) {
        usernameInput.value = status.savedUsername;
      }

      if (status.hasSavedCredentials) {
        const displayUser = status.savedUsername ? (' (' + status.savedUsername + ')') : '';
        btnFaceIdText.textContent = 'Đăng nhập bằng ' + bioName + displayUser;
        btnFaceId.classList.remove('hidden');

        if (!isExplicitLogout && navigator.onLine !== false) {
          setTimeout(() => { triggerBiometricLogin(true); }, 280);
        }
      }
    } catch (_) {
      if (cardEl) cardEl.style.opacity = '1';
    }
  }

  async function triggerBiometricLogin(isSilentAuto) {
    const native = getNative();
    if (!native || !native.biometricLogin) return;
    if (navigator.onLine === false) {
      if (!isSilentAuto) window.location.href = 'offline.html';
      return;
    }
    hideAlert();
    btnFaceId.disabled = true;
    try {
      const res = await native.biometricLogin();
      if (res && res.success && res.token && res.user) {
        const defComp = String(res.default_company || res.user.active_company_code || 'HQ').toUpperCase();
        const sessionObj = buildErpSessionPayload(res.user, res.token, defComp);
        await native.openErpSession({
          origin: LOCKED_ORIGIN,
          token: res.token,
          companyCode: defComp,
          sessionJson: JSON.stringify(sessionObj)
        });
      } else if (res && res.error && !isSilentAuto) {
        showAlert(res.error);
      }
    } catch (err) {
      const msg = String((err && err.message) || err || '');
      if (!isSilentAuto && !/cancel|user fallback|laerror/i.test(msg)) {
        showAlert(msg || 'Không thể xác thực sinh trắc học. Vui lòng đăng nhập bằng mật khẩu.');
      }
    } finally {
      btnFaceId.disabled = false;
    }
  }

  btnFaceId.addEventListener('click', () => triggerBiometricLogin(false));

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert();

    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      showAlert('Vui lòng nhập đầy đủ Tên đăng nhập và Mật khẩu.');
      return;
    }

    if (navigator.onLine === false) {
      window.location.href = 'offline.html';
      return;
    }

    btnSubmit.disabled = true;
    btnSubmit.innerHTML = '<span>Đang kiểm tra...</span>';

    try {
      const native = getNative();
      if (native && native.loginToServer) {
        const data = await native.loginToServer({
          origin: LOCKED_ORIGIN,
          username,
          password,
          saveBiometric: !!(chkBiometric.checked && biometricMeta.available)
        });

        if (!data || !data.success) {
          passwordInput.value = '';
          showAlert((data && data.error) || 'Sai tên đăng nhập hoặc mật khẩu.');
          return;
        }

        localStorage.setItem(STORAGE_LAST_USER_KEY, username);
        passwordInput.value = '';
        const defComp = String(data.default_company || data.user.active_company_code || 'HQ').toUpperCase();
        const sessionObj = buildErpSessionPayload(data.user, data.token, defComp);
        await native.openErpSession({
          origin: LOCKED_ORIGIN,
          token: data.token,
          companyCode: defComp,
          sessionJson: JSON.stringify(sessionObj)
        });
      } else {
        const r = await fetch(LOCKED_ORIGIN + '/api/users/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await r.json();
        if (!data || !data.success) {
          passwordInput.value = '';
          showAlert((data && data.error) || 'Sai tên đăng nhập hoặc mật khẩu.');
          return;
        }
        localStorage.setItem(STORAGE_LAST_USER_KEY, username);
        passwordInput.value = '';
        window.location.href = LOCKED_ORIGIN + '/dashboard.html';
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (/offline|network|internet|timed out|cannot connect/i.test(msg)) {
        window.location.href = 'offline.html';
        return;
      }
      showAlert(msg || 'Không thể kết nối đến máy chủ SUNGO ERP. Vui lòng kiểm tra kết nối mạng.');
    } finally {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = SUBMIT_DEFAULT_HTML;
    }
  });

  const params = new URLSearchParams(window.location.search);
  if (params.get('logged_out') === '1') {
    showAlert('Đã đăng xuất an toàn.', 'info');
  }

  initBiometrics();
})();
