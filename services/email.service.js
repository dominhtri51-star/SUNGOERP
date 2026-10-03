const nodemailer = require('nodemailer');

class EmailService {
    constructor() {
        this.transporter = null;
        this.initTransporter();
    }

    initTransporter() {
        const host = process.env.SMTP_HOST || 'smtp.gmail.com';
        const port = parseInt(process.env.SMTP_PORT || '465', 10);
        const user = process.env.SMTP_USER || process.env.GMAIL_USER;
        const pass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASS;

        if (user && pass) {
            this.transporter = nodemailer.createTransport({
                host,
                port,
                secure: port === 465,
                auth: { user, pass }
            });
            console.log(`[EmailService] Initialized SMTP transporter for: ${user}`);
        } else {
            console.log('[EmailService] SMTP credentials not fully configured. Email OTP will run in Dev / Log mode.');
        }
    }

    /**
     * Gửi mã OTP đăng nhập qua Email
     */
    async sendOtpEmail({ to, otpCode, customerName }) {
        if (!to) throw new Error('Email người nhận không hợp lệ!');

        const subject = `[SUNGO] Mã xác thực đăng nhập của bạn: ${otpCode}`;
        const html = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(135deg, #059669, #0d9488); padding: 24px 20px; text-align: center;">
                    <h2 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 800; letter-spacing: 0.5px;">CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO</h2>
                    <p style="color: #d1fae5; margin: 6px 0 0; font-size: 13px;">Mã xác thực đăng nhập Cổng Đặt Hàng B2B & B2C</p>
                </div>
                <div style="padding: 24px 20px; color: #334155; font-size: 14px; line-height: 1.6;">
                    <p>Xin chào <b>${customerName || 'Quý khách'}</b>,</p>
                    <p>Bạn vừa yêu cầu mã xác thực để đăng nhập vào <b>Cổng Đặt Hàng SUNGO</b> (app.sungo.vn/portal). Đây là mã OTP của bạn:</p>
                    <div style="background: #f8fafc; border: 2px dashed #059669; border-radius: 12px; padding: 18px; text-align: center; margin: 20px 0;">
                        <span style="font-family: 'Courier New', Courier, monospace; font-size: 34px; font-weight: 900; letter-spacing: 8px; color: #059669;">${otpCode}</span>
                        <p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">Mã này có hiệu lực trong vòng <b>10 phút</b>. Tuyệt đối không chia sẻ mã cho bất kỳ ai.</p>
                    </div>
                    <p style="font-size: 13px; color: #64748b; margin-top: 24px;">Nếu bạn không yêu cầu mã này, vui lòng bỏ qua email hoặc thông báo ngay cho ban quản trị SUNGO.</p>
                </div>
                <div style="background: #f1f5f9; padding: 14px 20px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
                    SUNGO SOLAR ERP • Hotline: 0979 888 999 - 0988 762 435<br/>
                    Trụ sở: 123 Đường Số 7, KDC Vĩnh Lộc, P. Bình Hưng Hoà B, Q. Bình Tân, TP. HCM
                </div>
            </div>
        `;

        if (!this.transporter) {
            console.log(`[EmailService DEV] Simulated OTP to ${to}: ${otpCode}`);
            return {
                sent: false,
                simulated: true,
                otpCode,
                message: `Mã OTP đã được gửi đến ${to} (Chế độ mô phỏng kiểm thử: ${otpCode})`
            };
        }

        try {
            const sender = process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@sungo.vn';
            await this.transporter.sendMail({
                from: `"Điện Mặt Trời SUNGO" <${sender}>`,
                to,
                subject,
                html
            });
            console.log(`[EmailService] Successfully sent OTP email to: ${to}`);
            return {
                sent: true,
                message: `Đã gửi mã xác thực 6 số đến hộp thư ${to}`
            };
        } catch (err) {
            console.error('[EmailService ERROR] Failed to send email:', err);
            // Fallback gracefully so login is not completely blocked
            return {
                sent: false,
                simulated: true,
                otpCode,
                message: `Không thể kết nối máy chủ gửi mail: ${err.message}. Mã OTP tạm thời: ${otpCode}`
            };
        }
    }
}

module.exports = new EmailService();
