package vn.sungo.erp;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public class SungoFirebaseMessagingService extends FirebaseMessagingService {

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(SungoNativePlugin.KEY_FCM_TOKEN, token).apply();
        SungoCallNotifier.syncFcmTokenWithBackend(this);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);
        Map<String, String> data = remoteMessage.getData();
        if (data == null || data.isEmpty()) return;

        String signalType = data.get("signal_type");
        String callId = data.get("call_id");
        String source = data.get("source");
        boolean isMissedCall = "true".equalsIgnoreCase(data.get("is_missed_call"));
        boolean isCall = "true".equalsIgnoreCase(data.get("is_call")) && !isMissedCall;

        if ("CALL_CANCELLED".equalsIgnoreCase(signalType)) {
            SungoCallNotifier.stopIncomingCallAlert(this, callId);
            return;
        }

        if (isMissedCall) {
            SungoCallNotifier.stopIncomingCallAlert(this, callId);
            SungoCallNotifier.showStandardNotification(
                this,
                data.get("title"),
                data.get("body"),
                data.get("url"),
                data.get("tag"),
                source
            );
            return;
        }

        if (isCall || "INCOMING_CALL".equalsIgnoreCase(signalType) || "ZALO_INCOMING_CALL".equalsIgnoreCase(signalType)) {
            SungoCallNotifier.startIncomingCallAlert(
                this,
                callId,
                data.get("caller_id"),
                data.get("caller_name"),
                data.get("caller_role"),
                data.get("call_type"),
                source,
                data.get("conversation_id"),
                data.get("url")
            );
            return;
        }

        SungoCallNotifier.showStandardNotification(
            this,
            data.get("title"),
            data.get("body"),
            data.get("url"),
            data.get("tag"),
            source
        );
    }
}
