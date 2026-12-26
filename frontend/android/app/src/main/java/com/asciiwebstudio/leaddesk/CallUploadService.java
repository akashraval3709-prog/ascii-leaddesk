package com.asciiwebstudio.leaddesk;

import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.TimeZone;
import java.util.concurrent.Executors;

public class CallUploadService extends Service {
    private static final int FG_ID = 9821;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        CallReceiver.ensureChannel(this);
        NotificationCompat.Builder fgBuilder = new NotificationCompat.Builder(this, CallReceiver.CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("ASCII LeadDesk AI")
                .setContentText("Analyzing call recording & saving lead...")
                .setOngoing(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(FG_ID, fgBuilder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(FG_ID, fgBuilder.build());
        }

        if (intent == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        final String phone = intent.getStringExtra("phone");
        final int duration = intent.getIntExtra("duration_seconds", 0);
        final String filePath = intent.getStringExtra("file_path");
        final int leadId = intent.getIntExtra("lead_id", -1);
        final int resultNotifId = intent.getIntExtra("notif_id", 9822);

        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                uploadAndAnalyze(phone, duration, filePath, leadId, resultNotifId);
            } finally {
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf(startId);
            }
        });

        return START_NOT_STICKY;
    }

    private void uploadAndAnalyze(String phone, int duration, String filePath, int leadId, int resultNotifId) {
        if (filePath == null || filePath.isEmpty()) {
            notifyResult(resultNotifId, "LeadDesk Upload Failed", "No recording file path found.");
            return;
        }
        File file = new File(filePath);
        if (!file.exists()) {
            notifyResult(resultNotifId, "LeadDesk Upload Failed", "Recording file no longer exists.");
            return;
        }

        String boundary = "----LeadDeskBoundary" + System.currentTimeMillis();
        String baseUrl = CallStore.getBackendUrl(this);
        String endpoint = baseUrl + "/api/ai/analyze-audio";

        // Wake up Render free server if sleeping before uploading audio
        try {
            HttpURLConnection wakeConn = (HttpURLConnection) new URL(baseUrl + "/health").openConnection();
            wakeConn.setRequestMethod("GET");
            wakeConn.setConnectTimeout(45_000);
            wakeConn.setReadTimeout(45_000);
            wakeConn.getResponseCode();
            wakeConn.disconnect();
        } catch (Exception ignored) {}

        for (int attempt = 1; attempt <= 2; attempt++) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(endpoint).openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(45_000);
                conn.setReadTimeout(180_000);
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

                int tzMinutes = TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000;

                try (DataOutputStream out = new DataOutputStream(conn.getOutputStream())) {
                    writeFormField(out, boundary, "phone", phone == null ? "" : phone);
                    if (leadId > 0) writeFormField(out, boundary, "lead_id", String.valueOf(leadId));
                    writeFormField(out, boundary, "duration_seconds", String.valueOf(duration));
                    writeFormField(out, boundary, "tz_offset_minutes", String.valueOf(tzMinutes));
                    writeFormField(out, boundary, "auto_save", "true");
                    writeFormField(out, boundary, "mode", "recording");

                    out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
                    String safeName = file.getName().replace("\"", "");
                    out.write(("Content-Disposition: form-data; name=\"audio\"; filename=\"" + safeName + "\"\r\n").getBytes(StandardCharsets.UTF_8));
                    out.write("Content-Type: application/octet-stream\r\n\r\n".getBytes(StandardCharsets.UTF_8));
                    try (FileInputStream fis = new FileInputStream(file)) {
                        byte[] buf = new byte[8192];
                        int read;
                        while ((read = fis.read(buf)) != -1) {
                            out.write(buf, 0, read);
                        }
                    }
                    out.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }

                int code = conn.getResponseCode();
                if ((code == 502 || code == 503) && attempt == 1) {
                    conn.disconnect();
                    try { Thread.sleep(3000L); } catch (InterruptedException ignored) {}
                    continue;
                }

                InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                StringBuilder sb = new StringBuilder();
                if (stream != null) {
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                    }
                }

                if (code >= 200 && code < 300) {
                    JSONObject json = new JSONObject(sb.toString());
                    if (!json.optBoolean("is_business_call", true) && json.isNull("saved_lead")) {
                        notifyResult(resultNotifId, "Skipped Personal Call", json.optString("skipped_reason", "Not a business call."));
                    } else {
                        String name = json.optString("business_name", phone);
                        String summary = json.optString("summary", "Saved to ASCII LeadDesk.");
                        notifyResult(resultNotifId, "Saved: " + name, summary);
                    }
                } else {
                    String detail = "Server error (" + code + ")";
                    try {
                        JSONObject err = new JSONObject(sb.toString());
                        if (err.has("detail")) detail = err.getString("detail");
                    } catch (Exception ignored) {}
                    notifyResult(resultNotifId, "LeadDesk AI Error", detail);
                }
                return;
            } catch (Exception e) {
                if (attempt == 1) {
                    try { Thread.sleep(2000L); } catch (InterruptedException ignored) {}
                    continue;
                }
                notifyResult(resultNotifId, "LeadDesk Upload Failed", e.getMessage() != null ? e.getMessage() : "Network error");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
    }

    private static void writeFormField(DataOutputStream out, String boundary, String name, String value) throws Exception {
        out.writeBytes("--" + boundary + "\r\n");
        out.writeBytes("Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n");
        out.write(value.getBytes(StandardCharsets.UTF_8));
        out.writeBytes("\r\n");
    }

    private void notifyResult(int id, String title, String text) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CallReceiver.CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_menu_save)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setAutoCancel(true);
        nm.notify(id, b.build());
    }
}
