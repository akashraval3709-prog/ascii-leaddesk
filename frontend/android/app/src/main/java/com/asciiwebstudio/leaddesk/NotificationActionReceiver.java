package com.asciiwebstudio.leaddesk;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;

public class NotificationActionReceiver extends BroadcastReceiver {
    public static final String ACTION_SAVE_AI = "com.asciiwebstudio.leaddesk.ACTION_SAVE_AI";
    public static final String ACTION_DISMISS = "com.asciiwebstudio.leaddesk.ACTION_DISMISS";
    public static final String ACTION_ALWAYS_IGNORE = "com.asciiwebstudio.leaddesk.ACTION_ALWAYS_IGNORE";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        int notifId = intent.getIntExtra("notif_id", 0);

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && notifId != 0) {
            nm.cancel(notifId);
        }

        if (ACTION_DISMISS.equals(action)) {
            return;
        }

        if (ACTION_ALWAYS_IGNORE.equals(action)) {
            String phone = intent.getStringExtra("phone");
            if (phone != null && !phone.isEmpty()) {
                CallStore.addIgnoredNumber(context, phone, phone);
                final PendingResult pending = goAsync();
                Executors.newSingleThreadExecutor().execute(() -> {
                    try {
                        String endpoint = CallStore.getBackendUrl(context) + "/api/ignore-list";
                        HttpURLConnection conn = (HttpURLConnection) new URL(endpoint).openConnection();
                        conn.setRequestMethod("POST");
                        conn.setDoOutput(true);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(15000);
                        conn.setRequestProperty("Content-Type", "application/json");
                        JSONObject body = new JSONObject();
                        body.put("phone", phone);
                        body.put("source", "notification");
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                        }
                        conn.getResponseCode();
                        conn.disconnect();
                    } catch (Exception ignored) {
                    } finally {
                        pending.finish();
                    }
                });
            }
            return;
        }

        if (ACTION_SAVE_AI.equals(action)) {
            Intent svc = new Intent(context, CallUploadService.class);
            svc.putExtra("phone", intent.getStringExtra("phone"));
            svc.putExtra("duration_seconds", intent.getIntExtra("duration_seconds", 0));
            svc.putExtra("file_path", intent.getStringExtra("file_path"));
            svc.putExtra("lead_id", intent.getIntExtra("lead_id", -1));
            svc.putExtra("notif_id", notifId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(svc);
            } else {
                context.startService(svc);
            }
        }
    }
}
