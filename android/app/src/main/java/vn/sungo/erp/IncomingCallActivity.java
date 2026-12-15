package vn.sungo.erp;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

public class IncomingCallActivity extends Activity {

    private String callId = "";
    private String callerId = "";
    private String callerName = "Đồng nghiệp SUNGO";
    private String callerRole = "Cuộc gọi thoại nội bộ";
    private String source = "workplace";
    private String conversationId = "";
    private String targetUrl = "/dashboard.html#workplace";

    private final BroadcastReceiver dismissReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            finish();
        }
    };

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(Color.parseColor("#060C18"));
        getWindow().setNavigationBarColor(Color.parseColor("#060C18"));

        readExtras(getIntent());
        buildLiquidGlassCallLayout();

        IntentFilter filter = new IntentFilter(SungoCallNotifier.ACTION_DISMISS_CALL_UI);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(dismissReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(dismissReceiver, filter);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readExtras(intent);
        buildLiquidGlassCallLayout();
    }

    private void readExtras(Intent intent) {
        if (intent == null) return;
        callId = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_CALL_ID), "");
        callerId = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_CALLER_ID), "");
        callerName = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_CALLER_NAME), "Đồng nghiệp SUNGO");
        callerRole = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_CALLER_ROLE), "Cuộc gọi đến");
        source = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_CALL_SOURCE), "workplace");
        conversationId = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_CONVERSATION_ID), "");
        targetUrl = safeStr(intent.getStringExtra(SungoCallNotifier.EXTRA_TARGET_URL), "/dashboard.html#workplace");
    }

    private String safeStr(String val, String fallback) {
        return (val == null || val.trim().isEmpty()) ? fallback : val.trim();
    }

    private int dp(int value) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics());
    }

    private void buildLiquidGlassCallLayout() {
        final boolean isZalo = "zalo_crm".equalsIgnoreCase(source);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(28), dp(64), dp(28), dp(54));

        GradientDrawable bgGrad = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { Color.parseColor("#0D1F3C"), Color.parseColor("#060C18") }
        );
        root.setBackground(bgGrad);

        // Badge nguồn cuộc gọi
        TextView badge = new TextView(this);
        badge.setText(isZalo ? "KHÁCH GỌI ZALO CRM" : "CUỘC GỌI ĐẾN SUNGO ERP");
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(isZalo ? Color.parseColor("#7DD3FC") : Color.parseColor("#6EE7B7"));
        badge.setPadding(dp(16), dp(7), dp(16), dp(7));
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setCornerRadius(dp(99));
        badgeBg.setColor(isZalo ? Color.parseColor("#330284C7") : Color.parseColor("#3310B981"));
        badgeBg.setStroke(dp(1), isZalo ? Color.parseColor("#6638BDF8") : Color.parseColor("#6634D399"));
        badge.setBackground(badgeBg);
        root.addView(badge, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        // Khoảng đệm trên
        LinearLayout topSpacer = new LinearLayout(this);
        root.addView(topSpacer, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 0.8f));

        // Vòng Avatar Liquid Glass
        TextView avatar = new TextView(this);
        avatar.setText(extractInitials(callerName));
        avatar.setTextSize(TypedValue.COMPLEX_UNIT_SP, 34);
        avatar.setTypeface(Typeface.DEFAULT_BOLD);
        avatar.setTextColor(Color.WHITE);
        avatar.setGravity(Gravity.CENTER);
        GradientDrawable avatarBg = new GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            isZalo
                ? new int[] { Color.parseColor("#0284C7"), Color.parseColor("#2563EB") }
                : new int[] { Color.parseColor("#0EA5E9"), Color.parseColor("#10B981") }
        );
        avatarBg.setShape(GradientDrawable.OVAL);
        avatarBg.setStroke(dp(3), Color.parseColor("#55FFFFFF"));
        avatar.setBackground(avatarBg);
        LinearLayout.LayoutParams avatarLp = new LinearLayout.LayoutParams(dp(116), dp(116));
        avatarLp.bottomMargin = dp(24);
        root.addView(avatar, avatarLp);

        // Tên người gọi
        TextView nameTv = new TextView(this);
        nameTv.setText(callerName);
        nameTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 25);
        nameTv.setTypeface(Typeface.DEFAULT_BOLD);
        nameTv.setTextColor(Color.WHITE);
        nameTv.setGravity(Gravity.CENTER);
        root.addView(nameTv, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        // Chức vụ / Chi nhánh / Tài khoản Zalo
        TextView roleTv = new TextView(this);
        roleTv.setText(callerRole);
        roleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        roleTv.setTextColor(Color.parseColor("#CBD5E1"));
        roleTv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams roleLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        roleLp.topMargin = dp(8);
        root.addView(roleTv, roleLp);

        TextView hintTv = new TextView(this);
        hintTv.setText(isZalo ? "Đang đổ chuông báo khách gọi..." : "Đang đổ chuông đàm thoại trực tuyến...");
        hintTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        hintTv.setTextColor(Color.parseColor("#94A3B8"));
        hintTv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        hintLp.topMargin = dp(10);
        root.addView(hintTv, hintLp);

        // Khoảng đệm dưới
        LinearLayout bottomSpacer = new LinearLayout(this);
        root.addView(bottomSpacer, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1.2f));

        // Cụm 2 nút Từ chối & Trả lời ngay
        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        btnRow.setGravity(Gravity.CENTER);

        LinearLayout rejectCol = createActionButton(
            "✕",
            isZalo ? "Tắt chuông" : "Từ chối",
            Color.parseColor("#EF4444"),
            Color.parseColor("#FCA5A5"),
            v -> onRejectClicked()
        );
        LinearLayout acceptCol = createActionButton(
            "✆",
            isZalo ? "Mở Chat Zalo" : "Trả lời ngay",
            Color.parseColor("#10B981"),
            Color.parseColor("#6EE7B7"),
            v -> onAcceptClicked()
        );

        LinearLayout.LayoutParams col1Lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        LinearLayout.LayoutParams col2Lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        btnRow.addView(rejectCol, col1Lp);
        btnRow.addView(acceptCol, col2Lp);

        root.addView(btnRow, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        setContentView(root);
    }

    private LinearLayout createActionButton(String symbol, String label, int circleColor, int labelColor, android.view.View.OnClickListener listener) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER);

        TextView btn = new TextView(this);
        btn.setText(symbol);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setTextColor(Color.WHITE);
        btn.setGravity(Gravity.CENTER);

        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(circleColor);
        btn.setBackground(circle);
        btn.setOnClickListener(listener);

        col.addView(btn, new LinearLayout.LayoutParams(dp(74), dp(74)));

        TextView lbl = new TextView(this);
        lbl.setText(label);
        lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        lbl.setTypeface(Typeface.DEFAULT_BOLD);
        lbl.setTextColor(labelColor);
        lbl.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lblLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        lblLp.topMargin = dp(10);
        col.addView(lbl, lblLp);

        return col;
    }

    private String extractInitials(String fullName) {
        if (fullName == null || fullName.trim().isEmpty()) return "SG";
        String[] parts = fullName.trim().split("\\s+");
        if (parts.length == 1) {
            return parts[0].substring(0, Math.min(2, parts[0].length())).toUpperCase();
        }
        String a = parts[parts.length - 2].substring(0, 1);
        String b = parts[parts.length - 1].substring(0, 1);
        return (a + b).toUpperCase();
    }

    private void onRejectClicked() {
        SungoCallNotifier.stopIncomingCallAlert(this, callId);
        SungoCallNotifier.sendRejectCallToBackend(this, callId, callerId, source);
        finish();
    }

    private void onAcceptClicked() {
        SungoCallNotifier.stopIncomingCallAlert(this, callId);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                km.requestDismissKeyguard(this, null);
            }
        }

        Intent answerIntent = new Intent(this, MainActivity.class);
        answerIntent.setAction(SungoCallNotifier.ACTION_ANSWER_CALL);
        answerIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        answerIntent.putExtra(SungoCallNotifier.EXTRA_CALL_ID, callId);
        answerIntent.putExtra(SungoCallNotifier.EXTRA_CALLER_ID, callerId);
        answerIntent.putExtra(SungoCallNotifier.EXTRA_CALL_SOURCE, source);
        answerIntent.putExtra(SungoCallNotifier.EXTRA_CONVERSATION_ID, conversationId);
        answerIntent.putExtra(SungoCallNotifier.EXTRA_TARGET_URL, targetUrl);
        answerIntent.putExtra(SungoCallNotifier.EXTRA_AUTO_ANSWER, true);
        startActivity(answerIntent);
        finish();
    }

    @Override
    protected void onDestroy() {
        try {
            unregisterReceiver(dismissReceiver);
        } catch (Exception ignored) {}
        super.onDestroy();
    }
}
