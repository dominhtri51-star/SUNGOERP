package vn.sungo.erp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class SungoCallActionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        if (SungoCallNotifier.ACTION_REJECT_CALL.equals(intent.getAction())) {
            String callId = intent.getStringExtra(SungoCallNotifier.EXTRA_CALL_ID);
            String callerId = intent.getStringExtra(SungoCallNotifier.EXTRA_CALLER_ID);
            String source = intent.getStringExtra(SungoCallNotifier.EXTRA_CALL_SOURCE);

            SungoCallNotifier.stopIncomingCallAlert(context, callId);
            SungoCallNotifier.sendRejectCallToBackend(context, callId, callerId, source);
        }
    }
}
