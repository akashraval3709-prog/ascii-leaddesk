package com.asciiwebstudio.leaddesk;

import android.app.NotificationManager;
import android.app.PendingIntent;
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
import java.util.concurrent.ExecutorService;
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
        updateForeground("Uploading call recording...");

        if (intent == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        final String phone = intent.getStringExtra("phone");
        final int duration = intent.getIntExtra("duration_seconds", 0);
        final String filePath = intent.getStringExtra("file_path");
        final int leadId = intent.getIntExtra("lead_id", -1);
        final int resultNotifId = intent.getIntExtra("notif_id", 9822);

        final ExecutorService exec = Executors.newSingleThreadExecutor();
        exec.execute(() -> {
            try {
                uploadAndPollJob(phone, duration, filePath, leadId, resultNotifId);
            } finally {
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf(startId);
                exec.shutdown();
            }
        });

        return START_NOT_STICKY;
    }

    private void updateForeground(String text) {
        NotificationCompat.Builder fgBuilder = new NotificationCompat.Builder(this, CallReceiver.CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("ASCII LeadDesk AI")
                .setContentText(text)
                .setOngoing(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(FG_ID, fgBuilder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(FG_ID, fgBuilder.build());
        }
    }

    private void uploadAndPollJob(String phone, int duration, String filePath, int leadId, int resultNotifId) {
        if (filePath == null || filePath.isEmpty()) {
            notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk Upload Failed", "No recording file path found.");
            return;
        }
        File file = new File(filePath);
        if (!file.exists()) {
            notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk Upload Failed", "Recording file no longer exists.");
            return;
        }

        String boundary = "----LeadDeskBoundary" + System.currentTimeMillis();
        String baseUrl = CallStore.getBackendUrl(this);
        String authToken = CallStore.getAuthToken(this);
        if (authToken == null || authToken.isEmpty()) {
            notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "Login Required", "Open ASCII LeadDesk and log in first to sync calls.");
            return;
        }
        String createJobUrl = baseUrl + "/api/ai/jobs";

        // Wake Render free server cleanly before streaming upload
        try {
            HttpURLConnection wakeConn = (HttpURLConnection) new URL(baseUrl + "/health").openConnection();
            wakeConn.setRequestMethod("GET");
            wakeConn.setConnectTimeout(45_000);
            wakeConn.setReadTimeout(45_000);
            wakeConn.getResponseCode();
            wakeConn.disconnect();
        } catch (Exception ignored) {}

        long jobId = -1;
        for (int attempt = 1; attempt <= 2; attempt++) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(createJobUrl).openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                // Stream upload directly in 64 KB chunks so large 100 MB recordings never OOM
                conn.setChunkedStreamingMode(65_536);
                conn.setConnectTimeout(45_000);
                conn.setReadTimeout(120_000);
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
                conn.setRequestProperty("Authorization", "Bearer " + authToken);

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
                        byte[] buf = new byte[16_384];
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

                String respText = readBody(conn, code >= 400);
                if (code >= 200 && code < 300) {
                    JSONObject obj = new JSONObject(respText);
                    jobId = obj.optLong("job_id", -1);
                    break;
                } else {
                    notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk AI Error", extractDetail(respText, "Upload error (" + code + ")"));
                    return;
                }
            } catch (Exception e) {
                if (attempt == 1) {
                    try { Thread.sleep(2000L); } catch (InterruptedException ignored) {}
                    continue;
                }
                notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk Upload Failed", e.getMessage() != null ? e.getMessage() : "Network error");
                return;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        if (jobId <= 0) {
            notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk AI Error", "Could not start background AI job.");
            return;
        }

        updateForeground("AI analyzing call recording...");

        // Adaptive polling saves battery & mobile radio wakeups on long calls (up to ~10 min)
        String pollUrl = baseUrl + "/api/ai/jobs/" + jobId;
        long startMs = System.currentTimeMillis();
        long maxWaitMs = 600_000L;
        while ((System.currentTimeMillis() - startMs) < maxWaitMs) {
            long elapsed = System.currentTimeMillis() - startMs;
            long sleepMs = elapsed < 30_000L ? 3_000L : (elapsed < 120_000L ? 6_000L : 12_000L);
            try {
                Thread.sleep(sleepMs);
            } catch (InterruptedException ignored) {
                break;
            }

            HttpURLConnection pollConn = null;
            try {
                pollConn = (HttpURLConnection) new URL(pollUrl).openConnection();
                pollConn.setRequestMethod("GET");
                pollConn.setRequestProperty("Authorization", "Bearer " + authToken);
                pollConn.setConnectTimeout(15_000);
                pollConn.setReadTimeout(15_000);
                int code = pollConn.getResponseCode();
                if (code >= 500) {
                    continue; // Retry transient proxy errors
                }
                String body = readBody(pollConn, code >= 400);
                if (code >= 400) {
                    notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk AI Error", extractDetail(body, "Job check failed (" + code + ")"));
                    return;
                }
                JSONObject job = new JSONObject(body);
                String status = job.optString("status", "");
                if ("completed".equals(status)) {
                    JSONObject result = job.optJSONObject("result");
                    if (result != null) {
                        if (!result.optBoolean("is_business_call", true) && result.isNull("saved_lead")) {
                            notifyResult(resultNotifId, "Skipped Personal Call", result.optString("skipped_reason", "Not a business call."));
                        } else {
                            String name = result.optString("business_name", phone);
                            String summary = result.optString("summary", "Saved to ASCII LeadDesk.");
                            notifyResult(resultNotifId, "Saved: " + name, summary);
                        }
                    } else {
                        notifyResult(resultNotifId, "Saved to ASCII LeadDesk", "Call recording processed.");
                    }
                    return;
                } else if ("failed".equals(status)) {
                    notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk AI Error", job.optString("error_detail", "AI processing failed."));
                    return;
                }
            } catch (Exception ignored) {
                // Network hiccup — keep polling until completed
            } finally {
                if (pollConn != null) pollConn.disconnect();
            }
        }

        notifyErrorWithRetry(resultNotifId, phone, leadId, filePath, "LeadDesk AI Timeout", "Processing took too long; check LeadDesk app shortly.");
    }

    private static String readBody(HttpURLConnection conn, boolean isError) {
        try (InputStream stream = isError ? conn.getErrorStream() : conn.getInputStream()) {
            if (stream == null) return "";
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static String extractDetail(String body, String fallback) {
        try {
            JSONObject err = new JSONObject(body);
            if (err.has("detail")) return err.getString("detail");
        } catch (Exception ignored) {}
        return fallback;
    }

    private static void writeFormField(DataOutputStream out, String boundary, String name, String value) throws Exception {
        out.write(("--" + boundary + "\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(("Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(value.getBytes(StandardCharsets.UTF_8));
        out.write("\r\n".getBytes(StandardCharsets.UTF_8));
    }

    private void notifyErrorWithRetry(int id, String phone, int leadId, String filePath, String title, String text) {
        CallStore.setPendingVoicePrompt(this, phone, leadId, filePath);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                this,
                id + 500,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        String msg = text + " Tap to retry or save manually.";
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CallReceiver.CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_notify_error)
                .setContentTitle(title)
                .setContentText(msg)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(msg))
                .setContentIntent(pi)
                .setAutoCancel(true);
        nm.notify(id, b.build());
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
