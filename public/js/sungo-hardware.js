/**
 * SUNGO ERP - HARDWARE & COMMUNICATION BRIDGE
 * Hỗ trợ:
 * 1. Gọi điện 1-chạm (Call Phone)
 * 2. Nhắn tin SMS với mẫu soạn sẵn (SMS Message)
 * 3. Mở Zalo Chat trực tiếp theo số điện thoại (Zalo Chat)
 * 4. In nhiệt Bluetooth 80mm (ESC/POS, Web Bluetooth & RawBT Android)
 */

(function(window) {
    'use strict';

    // Xóa dấu tiếng Việt cho máy in nhiệt để tránh lỗi font chữ
    function removeAccents(str) {
        if (!str) return '';
        return str
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/đ/g, 'd')
            .replace(/Đ/g, 'D');
    }

    // Căn đều 2 bên cho khổ giấy 80mm (Chuẩn 48 ký tự/dòng)
    function justifyLine(left, right, width = 48) {
        left = String(left || '');
        right = String(right || '');
        const spaces = width - left.length - right.length;
        if (spaces <= 0) return (left + ' ' + right).substring(0, width);
        return left + ' '.repeat(spaces) + right;
    }

    // Định dạng tiền tệ VND
    function formatMoney(amount) {
        if (!amount && amount !== 0) return '0 d';
        return Number(amount).toLocaleString('vi-VN') + ' d';
    }

    // Làm sạch số điện thoại
    function cleanPhoneNumber(phone) {
        if (!phone) return '';
        let cleaned = phone.replace(/[^0-9+]/g, '');
        if (cleaned.startsWith('84') && !cleaned.startsWith('+84')) {
            cleaned = '0' + cleaned.substring(2);
        }
        return cleaned;
    }

    const SUNGO_HARDWARE = {
        bleDevice: null,
        bleCharacteristic: null,
        isBleConnected: false,

        // ==========================================
        // 1. LIÊN LẠC: GỌI ĐIỆN, SMS, ZALO
        // ==========================================

        call: function(phone) {
            const clean = cleanPhoneNumber(phone);
            if (!clean) {
                alert('⚠️ Không tìm thấy số điện thoại hợp lệ để gọi!');
                return;
            }
            window.location.href = 'tel:' + clean;
        },

        sms: function(phone, message = '') {
            const clean = cleanPhoneNumber(phone);
            if (!clean) {
                alert('⚠️ Không tìm thấy số điện thoại hợp lệ!');
                return;
            }
            let url = 'sms:' + clean;
            if (message) {
                url += '?body=' + encodeURIComponent(message);
            }
            window.location.href = url;
        },

        zalo: function(phone) {
            const clean = cleanPhoneNumber(phone);
            if (!clean) {
                alert('⚠️ Không tìm thấy số điện thoại hợp lệ để mở Zalo!');
                return;
            }
            // Mở link Zalo Me trực tiếp
            window.open('https://zalo.me/' + clean, '_blank');
        },

        // Mở hộp thoại chọn hình thức liên lạc nhanh
        openContactModal: function(contactInfo = {}) {
            const name = contactInfo.name || 'Khách hàng';
            const phone = cleanPhoneNumber(contactInfo.phone || '');
            const orderCode = contactInfo.orderCode || '';
            const amount = contactInfo.amount ? formatMoney(contactInfo.amount) : '';

            if (!phone) {
                alert('⚠️ Không có số điện thoại để thực hiện liên lạc!');
                return;
            }

            // Mẫu tin nhắn soạn sẵn
            let defaultSms = `SUNGO ERP: Kính chào Quý khách ${removeAccents(name)}`;
            if (orderCode) defaultSms += `, đơn hàng ${orderCode}`;
            if (amount) defaultSms += ` trị giá ${amount}`;
            defaultSms += ` đã được xử lý. Cảm ơn Quý khách! Hotline: 0855959656`;

            // Xóa modal cũ nếu có
            const oldModal = document.getElementById('sungo-contact-modal');
            if (oldModal) oldModal.remove();

            const modal = document.createElement('div');
            modal.id = 'sungo-contact-modal';
            modal.className = 'fixed inset-0 z-[99999] flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4 animate-fade-in';
            modal.innerHTML = `
                <div class="bg-slate-900 border border-slate-700 text-white rounded-3xl w-full max-w-sm overflow-hidden shadow-2xl p-5 transform transition-all">
                    <div class="flex items-center justify-between pb-3 border-b border-slate-800">
                        <div class="flex items-center gap-2.5">
                            <div class="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-bold">
                                <i class="fas fa-headset"></i>
                            </div>
                            <div>
                                <h3 class="text-sm font-black text-amber-400">Liên Lạc Nhanh</h3>
                                <p class="text-[11px] text-slate-400 truncate max-w-[200px]">${name} - <span class="text-white font-mono font-bold">${phone}</span></p>
                            </div>
                        </div>
                        <button onclick="document.getElementById('sungo-contact-modal').remove()" class="w-8 h-8 rounded-lg bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition">
                            <i class="fas fa-times text-xs"></i>
                        </button>
                    </div>

                    <div class="grid grid-cols-3 gap-2.5 my-4">
                        <!-- Gọi điện -->
                        <button id="btn-action-call" class="flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl bg-emerald-600/20 border border-emerald-500/40 text-emerald-400 hover:bg-emerald-600 hover:text-white active:scale-95 transition cursor-pointer">
                            <div class="w-10 h-10 rounded-xl bg-emerald-500 text-slate-950 flex items-center justify-center text-lg font-black shadow-md">
                                <i class="fas fa-phone-alt"></i>
                            </div>
                            <span class="text-xs font-bold">Gọi Điện</span>
                        </button>

                        <!-- Zalo -->
                        <button id="btn-action-zalo" class="flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl bg-blue-600/20 border border-blue-500/40 text-blue-400 hover:bg-blue-600 hover:text-white active:scale-95 transition cursor-pointer">
                            <div class="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center text-lg font-black shadow-md">
                                <i class="fas fa-comment-dots"></i>
                            </div>
                            <span class="text-xs font-bold">Chat Zalo</span>
                        </button>

                        <!-- SMS -->
                        <button id="btn-action-sms" class="flex flex-col items-center justify-center gap-1.5 p-3 rounded-2xl bg-amber-600/20 border border-amber-500/40 text-amber-400 hover:bg-amber-600 hover:text-slate-950 active:scale-95 transition cursor-pointer">
                            <div class="w-10 h-10 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center text-lg font-black shadow-md">
                                <i class="fas fa-sms"></i>
                            </div>
                            <span class="text-xs font-bold">Gửi SMS</span>
                        </button>
                    </div>

                    <div class="bg-slate-950/60 p-3 rounded-2xl border border-slate-800 text-xs">
                        <div class="flex items-center justify-between mb-1.5">
                            <span class="text-[10px] uppercase font-bold text-slate-400">Nội dung SMS soạn mẫu:</span>
                            <button id="btn-copy-phone" class="text-[10px] text-amber-400 hover:underline flex items-center gap-1">
                                <i class="fas fa-copy"></i> Copy SĐT
                            </button>
                        </div>
                        <p class="text-slate-300 font-sans text-[11px] leading-relaxed italic bg-slate-900/80 p-2 rounded-xl border border-slate-800/50">${defaultSms}</p>
                    </div>
                </div>
            `;

            document.body.appendChild(modal);

            document.getElementById('btn-action-call').onclick = () => {
                SUNGO_HARDWARE.call(phone);
                modal.remove();
            };
            document.getElementById('btn-action-zalo').onclick = () => {
                SUNGO_HARDWARE.zalo(phone);
                modal.remove();
            };
            document.getElementById('btn-action-sms').onclick = () => {
                SUNGO_HARDWARE.sms(phone, defaultSms);
                modal.remove();
            };
            document.getElementById('btn-copy-phone').onclick = () => {
                navigator.clipboard.writeText(phone).then(() => {
                    alert('📋 Đã sao chép số điện thoại: ' + phone);
                });
            };
        },

        // ==========================================
        // 2. IN NHIỆT BLUETOOTH KHỔ 80MM (ESC/POS)
        // ==========================================

        /**
         * Sinh chuỗi lệnh ESC/POS cho máy in nhiệt 80mm
         * @param {Object} data - Thông tin đơn hàng / phiếu in
         * @returns {Uint8Array} Mảng byte ESC/POS nhị phân
         */
        generateEscPos80mm: function(data = {}) {
            const encoder = new TextEncoder();
            const buffer = [];

            function appendBytes(...bytes) {
                for (let b of bytes) buffer.push(b);
            }

            function appendText(text) {
                const encoded = encoder.encode(removeAccents(text));
                for (let i = 0; i < encoded.length; i++) {
                    buffer.push(encoded[i]);
                }
            }

            function appendLine(text = '') {
                appendText(text + '\n');
            }

            // 1. Khởi tạo máy in (ESC @)
            appendBytes(0x1B, 0x40);

            // 2. Header công ty (Căn giữa: ESC a 1)
            appendBytes(0x1B, 0x61, 0x01);
            
            // Tên công ty to đậm (ESC ! 0x30: Double Width + Height)
            appendBytes(0x1B, 0x21, 0x30);
            appendLine('SUNGO SOLAR ERP');
            
            // Trở về font thường (ESC ! 0x00)
            appendBytes(0x1B, 0x21, 0x00);
            appendLine('HE THONG DIEN MAT TROI THONG MINH');
            appendLine('Hotline: 0855.959.656 - Web: www.sungo.vn');
            appendLine('419/13 Song Hanh Ha Noi, P. Truong Tho, Thu Duc');
            
            // Tiêu đề phiếu (ESC ! 0x18: Bold + Double Height)
            appendBytes(0x1B, 0x21, 0x18);
            appendLine('\n' + (data.title || 'PHIEU HOA DON BAN HANG').toUpperCase());
            appendBytes(0x1B, 0x21, 0x00);

            // Căn trái: ESC a 0
            appendBytes(0x1B, 0x61, 0x00);
            appendLine('='.repeat(48));

            // Thông tin chung
            const dateStr = data.date || new Date().toLocaleString('vi-VN');
            appendLine(justifyLine('Ma phieu: ' + (data.code || 'N/A'), 'Ngay: ' + dateStr, 48));
            if (data.customerName) appendLine('Khach hang: ' + data.customerName);
            if (data.phone) appendLine('So DT: ' + data.phone);
            if (data.address) appendLine('Dia chi: ' + data.address);
            if (data.employee) appendLine('Nhan vien: ' + data.employee);

            appendLine('-'.repeat(48));

            // Bảng danh sách vật tư / thiết bị (Khổ 80mm - 48 ký tự)
            // Định dạng: 
            // Ten san pham (dong 1)
            // SL x Don gia                         Thanh tien (dong 2)
            appendLine(justifyLine('TEN THIET BI / SAN PHAM', 'THANH TIEN', 48));
            appendLine('-'.repeat(48));

            const items = data.items || [];
            if (items.length === 0) {
                appendLine('Khong co chi tiet hang hoa.');
            } else {
                items.forEach((item, index) => {
                    const name = `${index + 1}. ${item.name || item.product_name || 'San pham'}`;
                    appendLine(name.substring(0, 48));
                    
                    const qtyPrice = `   ${item.quantity || 1} ${item.unit || ''} x ${formatMoney(item.price || 0)}`;
                    const total = formatMoney((item.quantity || 1) * (item.price || 0));
                    appendLine(justifyLine(qtyPrice, total, 48));
                });
            }

            appendLine('='.repeat(48));

            // Tổng tiền & Thanh toán (Căn phải hoặc Justify)
            appendBytes(0x1B, 0x21, 0x08); // In đậm
            appendLine(justifyLine('TONG CONG THANH TOAN:', formatMoney(data.totalAmount || 0), 48));
            appendBytes(0x1B, 0x21, 0x00);

            if (data.discount) {
                appendLine(justifyLine('Chiet khau / Giam gia:', '-' + formatMoney(data.discount), 48));
            }
            if (data.paymentMethod) {
                appendLine(justifyLine('Hinh thuc:', data.paymentMethod, 48));
            }
            if (data.notes) {
                appendLine('Ghi chu: ' + data.notes);
            }

            // Footer (Căn giữa: ESC a 1)
            appendBytes(0x1B, 0x61, 0x01);
            appendLine('\n' + '-'.repeat(40));
            appendLine('CAM ON QUY KHACH DA TIN DUNG SUNGO!');
            appendLine('Bao hanh thiet bi chinh hang theo Serial.');
            appendLine('Phan mem quan tri nang luong: app.sungo.vn\n\n\n');

            // Lệnh cắt giấy (GS V 66 0) hoặc cuộn thêm giấy
            appendBytes(0x1D, 0x56, 0x42, 0x00);

            return new Uint8Array(buffer);
        },

        // Kết nối máy in qua Web Bluetooth (BLE)
        connectWebBluetooth: async function() {
            if (!navigator.bluetooth) {
                throw new Error('Trình duyệt của bạn chưa hỗ trợ Web Bluetooth. Vui lòng mở trên Google Chrome điện thoại Android!');
            }

            // Các service UUID phổ biến của máy in nhiệt Bluetooth
            const options = {
                acceptAllDevices: true,
                optionalServices: [
                    '000018f0-0000-1000-8000-00805f9b34fb',
                    '0000e7cf-0000-1000-8000-00805f9b34fb',
                    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
                    '0000ffe0-0000-1000-8000-00805f9b34fb',
                    '0000ff00-0000-1000-8000-00805f9b34fb'
                ]
            };

            const device = await navigator.bluetooth.requestDevice(options);
            const server = await device.gatt.connect();

            // Tìm service và characteristic có quyền WRITE
            let writeChar = null;
            const services = await server.getPrimaryServices();

            for (const s of services) {
                const chars = await s.getCharacteristics();
                for (const c of chars) {
                    if (c.properties.write || c.properties.writeWithoutResponse) {
                        writeChar = c;
                        break;
                    }
                }
                if (writeChar) break;
            }

            if (!writeChar) {
                throw new Error('Đã kết nối Bluetooth nhưng không tìm thấy cổng ghi dữ liệu in của máy in!');
            }

            this.bleDevice = device;
            this.bleCharacteristic = writeChar;
            this.isBleConnected = true;

            device.addEventListener('gattserverdisconnected', () => {
                this.isBleConnected = false;
                this.bleCharacteristic = null;
                console.log('Máy in Bluetooth đã ngắt kết nối.');
            });

            return device.name || 'Máy in Bluetooth 80mm';
        },

        // Gửi dữ liệu in qua Web Bluetooth
        printViaWebBluetooth: async function(escPosBytes) {
            if (!this.isBleConnected || !this.bleCharacteristic) {
                await this.connectWebBluetooth();
            }

            // Chia nhỏ mảng byte thành các gói 100 byte để không bị tràn bộ đệm máy in
            const CHUNK_SIZE = 100;
            for (let i = 0; i < escPosBytes.length; i += CHUNK_SIZE) {
                const chunk = escPosBytes.slice(i, i + CHUNK_SIZE);
                if (this.bleCharacteristic.properties.writeWithoutResponse) {
                    await this.bleCharacteristic.writeValueWithoutResponse(chunk);
                } else {
                    await this.bleCharacteristic.writeValue(chunk);
                }
                await new Promise(r => setTimeout(r, 25)); // Nghỉ 25ms giữa các gói
            }
        },

        // In siêu nhanh qua app RawBT (Phổ biến & mượt nhất cho máy in bill K80 tại Việt Nam)
        printViaRawBt: function(escPosBytes) {
            // Chuyển Uint8Array sang Base64
            let binary = '';
            for (let i = 0; i < escPosBytes.byteLength; i++) {
                binary += String.fromCharCode(escPosBytes[i]);
            }
            const base64 = window.btoa(binary);

            // Mở giao thức RawBT trên Android
            window.location.href = 'rawbt:data:application/octet-stream;base64,' + base64;
        },

        // Mở hộp thoại In Bluetooth 80mm
        openPrintModal80mm: function(invoiceData = {}) {
            const escPosBytes = this.generateEscPos80mm(invoiceData);

            // Xóa modal cũ nếu có
            const oldModal = document.getElementById('sungo-print-modal');
            if (oldModal) oldModal.remove();

            const modal = document.createElement('div');
            modal.id = 'sungo-print-modal';
            modal.className = 'fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4 animate-fade-in';
            modal.innerHTML = `
                <div class="bg-slate-900 border border-slate-700 text-white rounded-3xl w-full max-w-md overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
                    <!-- Header -->
                    <div class="p-4 bg-slate-950/80 border-b border-slate-800 flex items-center justify-between">
                        <div class="flex items-center gap-2.5">
                            <div class="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-bold">
                                <i class="fas fa-print"></i>
                            </div>
                            <div>
                                <h3 class="text-sm font-black text-amber-400">In Hóa Đơn Khổ 80mm (K80)</h3>
                                <p class="text-[11px] text-slate-400">Mã: <span class="text-white font-mono font-bold">${invoiceData.code || 'ERP-BILL'}</span></p>
                            </div>
                        </div>
                        <button onclick="document.getElementById('sungo-print-modal').remove()" class="w-8 h-8 rounded-lg bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition">
                            <i class="fas fa-times text-xs"></i>
                        </button>
                    </div>

                    <!-- Xem trước nội dung 80mm -->
                    <div class="p-4 overflow-y-auto flex-1 bg-slate-950/40">
                        <div class="bg-white text-slate-900 p-4 rounded-xl shadow-inner font-mono text-[11px] leading-tight select-none border border-slate-300 mx-auto" style="width: 290px;">
                            <div class="text-center font-black text-[13px] mb-1">SUNGO SOLAR ERP</div>
                            <div class="text-center text-[9px] text-slate-600 mb-2">HOTLINE: 0855.959.656</div>
                            <div class="text-center font-bold text-[11px] border-b border-dashed border-slate-400 pb-1 mb-2">
                                ${removeAccents(invoiceData.title || 'HOA DON BAN HANG').toUpperCase()}
                            </div>
                            <div class="text-[10px] mb-2 space-y-0.5">
                                <div>Ma: <strong>${invoiceData.code || 'N/A'}</strong></div>
                                <div>Khach: <strong>${removeAccents(invoiceData.customerName || 'Khach le')}</strong></div>
                                ${invoiceData.phone ? `<div>SDT: ${invoiceData.phone}</div>` : ''}
                            </div>
                            <div class="border-t border-b border-dashed border-slate-400 py-1 mb-2">
                                <div class="flex justify-between font-bold text-[10px]">
                                    <span>THIET BI</span>
                                    <span>T.TIEN</span>
                                </div>
                                ${(invoiceData.items || []).slice(0, 5).map(it => `
                                    <div class="mt-1">
                                        <div class="truncate">${removeAccents(it.name || it.product_name)}</div>
                                        <div class="flex justify-between text-slate-600 text-[9px]">
                                            <span>${it.quantity} x ${formatMoney(it.price)}</span>
                                            <span class="font-bold text-slate-900">${formatMoney((it.quantity || 1) * (it.price || 0))}</span>
                                        </div>
                                    </div>
                                `).join('')}
                                ${(invoiceData.items || []).length > 5 ? `<div class="text-center text-[9px] text-slate-500 mt-1">... va them ${(invoiceData.items.length - 5)} san pham nua</div>` : ''}
                            </div>
                            <div class="flex justify-between font-black text-[12px] pt-1">
                                <span>TONG CONG:</span>
                                <span>${formatMoney(invoiceData.totalAmount || 0)}</span>
                            </div>
                            <div class="text-center text-[9px] text-slate-500 mt-3 pt-2 border-t border-dashed border-slate-300">
                                CAM ON QUY KHACH!
                            </div>
                        </div>
                    </div>

                    <!-- Nút thao tác in -->
                    <div class="p-4 bg-slate-950/80 border-t border-slate-800 space-y-2.5">
                        <div class="grid grid-cols-2 gap-2">
                            <!-- In Bluetooth Trực Tiếp -->
                            <button id="btn-print-web-ble" class="bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-2 shadow-md transition active:scale-95 cursor-pointer">
                                <i class="fab fa-bluetooth-b text-sm"></i>
                                <span>In Bluetooth Trực Tiếp</span>
                            </button>

                            <!-- In Qua RawBT -->
                            <button id="btn-print-rawbt" class="bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-slate-950 font-black py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-2 shadow-md transition active:scale-95 cursor-pointer">
                                <i class="fas fa-bolt text-sm"></i>
                                <span>In Nhanh (RawBT)</span>
                            </button>
                        </div>

                        <!-- In qua hộp thoại hệ thống -->
                        <button id="btn-print-system" class="w-full bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white font-semibold py-2 px-3 rounded-xl text-[11px] flex items-center justify-center gap-2 transition cursor-pointer border border-slate-700">
                            <i class="fas fa-desktop"></i>
                            <span>In Qua Trình Duyệt / Hộp Thoại Máy In (A4/K80)</span>
                        </button>
                    </div>
                </div>
            `;

            document.body.appendChild(modal);

            // Sự kiện nút In Bluetooth Trực Tiếp
            const btnBle = document.getElementById('btn-print-web-ble');
            btnBle.onclick = async () => {
                btnBle.disabled = true;
                btnBle.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Đang kết nối...';
                try {
                    await SUNGO_HARDWARE.printViaWebBluetooth(escPosBytes);
                    alert('✅ Đã gửi lệnh in thành công đến máy in nhiệt Bluetooth 80mm!');
                    modal.remove();
                } catch (err) {
                    console.error('Lỗi in Web Bluetooth:', err);
                    alert('⚠️ Lỗi: ' + (err.message || 'Không thể kết nối máy in Bluetooth'));
                } finally {
                    btnBle.disabled = false;
                    btnBle.innerHTML = '<i class="fab fa-bluetooth-b text-sm"></i> In Bluetooth Trực Tiếp';
                }
            };

            // Sự kiện nút In Qua RawBT
            document.getElementById('btn-print-rawbt').onclick = () => {
                SUNGO_HARDWARE.printViaRawBt(escPosBytes);
                setTimeout(() => {
                    modal.remove();
                }, 1000);
            };

            // Sự kiện in hệ thống
            document.getElementById('btn-print-system').onclick = () => {
                modal.remove();
                window.print();
            };
        }
    };

    // Xuất ra toàn cục
    window.SUNGO_HARDWARE = SUNGO_HARDWARE;
    window.SUNGO = window.SUNGO || {};
    window.SUNGO.call = SUNGO_HARDWARE.call;
    window.SUNGO.sms = SUNGO_HARDWARE.sms;
    window.SUNGO.zalo = SUNGO_HARDWARE.zalo;
    window.SUNGO.openContactModal = SUNGO_HARDWARE.openContactModal;
    window.SUNGO.print80mm = SUNGO_HARDWARE.openPrintModal80mm;

})(window);
