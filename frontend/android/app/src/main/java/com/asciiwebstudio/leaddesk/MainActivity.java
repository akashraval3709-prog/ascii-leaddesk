package com.asciiwebstudio.leaddesk;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CallWatcherPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        captureVoiceIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        captureVoiceIntent(intent);
    }

    @Override
    public void onPause() {
        // Pause WebView JS timers when app is minimized or screen is off to stop background battery drain
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().onPause();
            getBridge().getWebView().pauseTimers();
        }
        super.onPause();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().resumeTimers();
            getBridge().getWebView().onResume();
        }
    }

    private void captureVoiceIntent(Intent intent) {
        if (intent == null) return;
        String phone = intent.getStringExtra("voice_phone");
        int leadId = intent.getIntExtra("voice_lead_id", -1);
        if ((phone != null && !phone.isEmpty()) || leadId > 0) {
            CallStore.setPendingVoicePrompt(this, phone, leadId);
        }
    }
}
