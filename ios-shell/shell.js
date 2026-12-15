(function () {
  'use strict';

  const STORAGE_ORIGIN_KEY = 'sungo_ios_selected_origin';
  const STORAGE_LAST_USER_KEY = 'sungo_ios_last_username';

  const netPill = document.getElementById('net-status');
  const netText = document.getElementById('net-status-text');
  const branchChips = Array.from(document.querySelectorAll('.branch-chip'));
  const btnToggleCustom = document.getElementById('btn-toggle-custom');
  const customWrap = document.getElementById('custom-domain-wrap');
  const customInput = document.getElementById('custom-origin-input');
  const alertBox = document.getElementById('alert-box');
  const loginForm = document.getElementById('login-form');
  const usernameInput = document.getElementById('username');
  const passwordInput = document.getElementById('password');
  const chkBiometric = document.getElementById('chk-biometric');
  const biometricLabelText = document.getElementById('biometric-label-text');
  const btnSubmit = document.getElementById('btn-submit');
  const btnFaceId = document.getElementById('btn-faceid');
  const btnFaceIdText = document.getElementById('btn-faceid-text');
  const btnQuickScan = document.getElementById('btn-quick-scan');
  const scanBox = document.getElementById('scan-result-box');
  const scanValue = document.getElementById('scan-result-value');
  const btnCopyScan = document.getElementById('btn-copy-scan');
  const brandSubtitle = document.getElementById('brand-subtitle');

  let selectedOrigin = localStorage.getItem(STORAGE_ORIGIN_KEY) || 'https://app.sungo.vn';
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

  function normalizeSungoOrigin(raw) {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return null;
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : ('https://' + trimmed);
    try {
      const u = new URL(withProto);
      if (u.protocol !== 'https:') return null;
      const host = u.hostname.toLowerCase();
      if (host !== 'sungo.vn' && !host.endsWith('.sungo.vn')) return null;
      if (host.startsWith('shop.') || host.startsWith('store.')) return null;
      return u.origin;
    } catch (_) {
      return null;
    }
  }

  function syncBranchUI(origin) {
    let matchedPreset = false;
    branchChips.forEach(chip => {
      if (chip.dataset.origin === origin) {
        chip.classList.add('active');
        matchedPreset = true;
      } else {
        chip.classList.remove('active');
      }
    });
    if (!matchedPreset && origin) {
      customWrap.classList.remove('hidden');
      customInput.value = origin;
    }
    localStorage.setItem(STORAGE_ORIGIN_KEY, origin);
    refreshCompanyBranding(origin);
  }

  async function refreshCompanyBranding(origin) {
    try {
      const native = getNative();
      let company = null;
      if (native && native.fetchCompanyInfo) {
        const res = await native.fetchCompanyInfo({ origin });
        company = res && res.company ? res.company : null;
      } else {
        const r = await fetch(origin + '/api/company-info');
        const d = await r.json();
        company = d && d.company ? d.company : null;
      }
      if (company && company.name) {
        brandSubtitle.textContent = company.name;
      }
    } catch (_) {}
  }

  function updateNetworkBadge() {
    const online = navigator.onLine !== false;
    if (online) {
      netPill.classList.remove('offline');
      netText.textContent = 'Trực tuyến';
    } else {
      netPill.classList.add('offline');
      netText.textContent = 'Ngoại tuyến';
    }
  }

  branchChips.forEach(chip => {
    chip.addEventListener('click', () => {
      selectedOrigin = chip.dataset.origin;
      customWrap.classList.add('hidden');
      hideAlert();
      syncBranchUI(selectedOrigin);
    });
  });

  btnToggleCustom.addEventListener('click', () => {
    customWrap.classList.toggle('hidden');
    if (!customWrap.classList.contains('hidden')) {
      customInput.focus();
    }
  });

  customInput.addEventListener('change', () => {
    const valid = normalizeSungoOrigin(customInput.value);
    if (!valid) {
      showAlert('Vui lòng nhập đúng tên miền nội bộ HTTPS thuộc *.sungo.vn (không dùng shop.sungo.vn).');
      return;
    }
    hideAlert();
    selectedOrigin = valid;
    syncBranchUI(selectedOrigin);
  });

  window.addEventListener('online', updateNetworkBadge);
  window.addEventListener('offline', updateNetworkBadge);
  updateNetworkBadge();

  const savedUser = localStorage.getItem(STORAGE_LAST_USER_KEY);
  if (savedUser) usernameInput.value = savedUser;
  syncBranchUI(selectedOrigin);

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
    try {
      const status = await native.getBiometricStatus();
      biometricMeta = status || biometricMeta;
      let bioName = 'Face ID';
      if (status.biometryType === 'touchId') bioName = 'Touch ID';
      else if (status.biometryType === 'androidBiometric') bioName = 'Vân tay / Mã khóa';
      biometricLabelText.textContent = 'Lưu mở khóa nhanh bằng ' + bioName;

      if (!status.available) {
        chkBiometric.checked = false;
        chkBiometric.parentElement.parentElement.classList.add('hidden');
        return;
      }

      if (status.savedOrigin) {
        const norm = normalizeSungoOrigin(status.savedOrigin);
        if (norm) {
          selectedOrigin = norm;
          syncBranchUI(selectedOrigin);
        }
      }
      if (status.savedUsername && !usernameInput.value) {
        usernameInput.value = status.savedUsername;
      }

      const params = new URLSearchParams(window.location.search);
      if (params.get('autoresume') === '1' && status.hasActiveSession && native.resumeActiveSession && navigator.onLine !== false) {
        const resumed = await native.resumeActiveSession();
        if (resumed && resumed.resumed) return;
      }

      if (status.hasSavedCredentials) {
        const displayUser = status.savedUsername ? (' (' + status.savedUsername + ')') : '';
        btnFaceIdText.textContent = 'Đăng nhập bằng ' + bioName + displayUser;
        btnFaceId.classList.remove('hidden');

        if (params.get('logged_out') !== '1' && navigator.onLine !== false) {
          // Tự động gợi ý mở khóa sinh trắc học khi mở app lần đầu
          setTimeout(() => { triggerBiometricLogin(true); }, 280);
        }
      }
    } catch (_) {}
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
      if (res && res.success && res.origin && res.token && res.user) {
        const defComp = String(res.default_company || res.user.active_company_code || 'HQ').toUpperCase();
        const sessionObj = buildErpSessionPayload(res.user, res.token, defComp);
        await native.openErpSession({
          origin: res.origin,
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

    if (!customWrap.classList.contains('hidden') && customInput.value.trim()) {
      const validCustom = normalizeSungoOrigin(customInput.value);
      if (!validCustom) {
        showAlert('Tên miền máy chủ chi nhánh không hợp lệ (chỉ chấp nhận https://*.sungo.vn).');
        return;
      }
      selectedOrigin = validCustom;
      localStorage.setItem(STORAGE_ORIGIN_KEY, selectedOrigin);
    }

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
    btnSubmit.innerHTML = '<span>Đang xác thực...</span>';

    try {
      const native = getNative();
      if (native && native.loginToServer) {
        const data = await native.loginToServer({
          origin: selectedOrigin,
          username,
          password,
          saveBiometric: !!(chkBiometric.checked && biometricMeta.available)
        });

        if (!data || !data.success) {
          showAlert((data && data.error) || 'Sai tài khoản hoặc mật khẩu.');
          return;
        }

        localStorage.setItem(STORAGE_LAST_USER_KEY, username);
        const defComp = String(data.default_company || data.user.active_company_code || 'HQ').toUpperCase();
        const sessionObj = buildErpSessionPayload(data.user, data.token, defComp);
        await native.openErpSession({
          origin: selectedOrigin,
          token: data.token,
          companyCode: defComp,
          sessionJson: JSON.stringify(sessionObj)
        });
      } else {
        // Fallback khi chạy thử trên trình duyệt
        const r = await fetch(selectedOrigin + '/api/users/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await r.json();
        if (!data || !data.success) {
          showAlert((data && data.error) || 'Đăng nhập thất bại.');
          return;
        }
        localStorage.setItem(STORAGE_LAST_USER_KEY, username);
        window.location.href = selectedOrigin + '/dashboard.html';
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (/offline|network|internet|timed out|cannot connect/i.test(msg)) {
        window.location.href = 'offline.html';
        return;
      }
      showAlert(msg || 'Không thể kết nối đến máy chủ SUNGO ERP. Vui lòng kiểm tra kết nối mạng!');
    } finally {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = '<span>Đăng nhập hệ thống</span>';
    }
  });

  btnQuickScan.addEventListener('click', async () => {
    const native = getNative();
    const scanFn = (native && native.scanBarcode)
      ? () => native.scanBarcode()
      : (window.SungoIOS && window.SungoIOS.scanBarcode ? () => window.SungoIOS.scanBarcode() : null);
    if (!scanFn) {
      showAlert('Tính năng quét Camera gốc sẽ hoạt động khi chạy trên ứng dụng di động SUNGO ERP.');
      return;
    }
    try {
      const res = await scanFn();
      if (res && res.code) {
        scanValue.textContent = res.code;
        scanBox.classList.remove('hidden');
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      if (msg && !/cancel/i.test(msg)) {
        showAlert(msg);
      }
    }
  });

  btnCopyScan.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(scanValue.textContent || '');
      btnCopyScan.textContent = 'Đã sao chép mã!';
      setTimeout(() => { btnCopyScan.textContent = 'Sao chép mã'; }, 1500);
    } catch (_) {}
  });

  document.getElementById('btn-open-warranty').addEventListener('click', () => {
    if (navigator.onLine === false) {
      window.location.href = 'offline.html';
      return;
    }
    window.location.href = selectedOrigin + '/warranty';
  });

  const btnOpenSupport = document.getElementById('btn-open-support');
  if (btnOpenSupport) {
    btnOpenSupport.addEventListener('click', () => {
      if (navigator.onLine === false) {
        window.location.href = 'offline.html';
        return;
      }
      window.location.href = selectedOrigin + '/support';
    });
  }

  document.getElementById('btn-open-privacy').addEventListener('click', () => {
    window.location.href = 'privacy.html';
  });

  const params = new URLSearchParams(window.location.search);
  if (params.get('logged_out') === '1') {
    const isAndroid = window.Capacitor && typeof window.Capacitor.getPlatform === 'function' && window.Capacitor.getPlatform() === 'android';
    showAlert(
      isAndroid
        ? 'Đã đăng xuất an toàn. Bạn có thể chuyển đổi Chi nhánh hoặc mở khóa sinh trắc học để vào lại.'
        : 'Đã đăng xuất an toàn. Bạn có thể chuyển đổi Chi nhánh hoặc chạm Face ID để vào lại.',
      'info'
    );
  }

  initBiometrics();
})();
