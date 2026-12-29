package com.asciiwebstudio.leaddesk;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.os.Build;
import android.provider.CallLog;
import android.telephony.TelephonyManager;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class CallReceiver extends BroadcastReceiver {
    public static final String CHANNEL_ID = "ascii_leaddesk_call_watcher";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) {
            return;
        }
        String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
        if (state == null) return;

        String prev = CallStore.getLastPhoneState(context);
        CallStore.setLastPhoneState(context, state);

        // Trigger only when transitioning back to IDLE from OFFHOOK/RINGING
        if (!TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
            return;
        }
        if (!TelephonyManager.EXTRA_STATE_OFFHOOK.equals(prev) && !TelephonyManager.EXTRA_STATE_RINGING.equals(prev)) {
            return;
        }

        final PendingResult pending = goAsync();
        final ExecutorService exec = Executors.newSingleThreadExecutor();
        exec.execute(() -> {
            try {
                // Wait briefly for CallLog + Dialer recording file flush (4.5s safer for Oppo F15)
                Thread.sleep(4500L);
                handleCallEnded(context.getApplicationContext());
            } catch (Exception ignored) {
            } finally {
                pending.finish();
                exec.shutdown();
            }
        });
    }

    private void handleCallEnded(Context ctx) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALL_LOG)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }

        Cursor cursor = null;
        String number = null;
        long callDateMs = 0L;
        long durationSec = 0L;

        try {
            cursor = ctx.getContentResolver().query(
                    CallLog.Calls.CONTENT_URI,
                    new String[]{
                            CallLog.Calls.NUMBER,
                            CallLog.Calls.DATE,
                            CallLog.Calls.DURATION,
                            CallLog.Calls.TYPE
                    },
                    null,
                    null,
                    CallLog.Calls.DATE + " DESC"
            );
            if (cursor != null && cursor.moveToFirst()) {
                number = cursor.getString(0);
                callDateMs = cursor.getLong(1);
                durationSec = cursor.getLong(2);
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) cursor.close();
        }

        if (number == null || number.trim().isEmpty()) return;
        if (durationSec < 8) return; // Skip missed / instant cut calls
        if (callDateMs <= CallStore.getLastProcessedCallTs(ctx)) return;
        CallStore.setLastProcessedCallTs(ctx, callDateMs);

        // 1) Ignore List check (personal/team numbers always silently skipped)
        if (CallStore.isIgnored(ctx, number)) {
            return;
        }

        long callEndMs = callDateMs + (durationSec * 1000L);
        File recording = CallStore.findMatchingRecording(ctx, number, callDateMs, callEndMs);
        JSONObject clientObj = CallStore.findClient(ctx, number);

        ensureChannel(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        int notifId = (int) ((callDateMs / 1000L) & 0x7FFFFFFF);
        String displayLabel = clientObj != null
                ? clientObj.optString("business_name", number)
                : number;

        long mins = durationSec / 60;
        long secs = durationSec % 60;
        String durStr = mins > 0 ? (mins + "m " + secs + "s") : (secs + "s");

        if (recording != null) {
            // Recording found -> Ask user with [ Save with AI ], [ Ignore ], [ Always Ignore ]
            Intent saveIntent = new Intent(ctx, NotificationActionReceiver.class);
            saveIntent.setAction(NotificationActionReceiver.ACTION_SAVE_AI);
            saveIntent.putExtra("notif_id", notifId);
            saveIntent.putExtra("phone", number);
            saveIntent.putExtra("duration_seconds", (int) durationSec);
            saveIntent.putExtra("file_path", recording.getAbsolutePath());
            saveIntent.putExtra("lead_id", clientObj != null ? clientObj.optInt("id", -1) : -1);

            PendingIntent savePi = PendingIntent.getBroadcast(
                    ctx,
                    notifId + 1,
                    saveIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Intent ignoreIntent = new Intent(ctx, NotificationActionReceiver.class);
            ignoreIntent.setAction(NotificationActionReceiver.ACTION_DISMISS);
            ignoreIntent.putExtra("notif_id", notifId);
            PendingIntent ignorePi = PendingIntent.getBroadcast(
                    ctx,
                    notifId + 2,
                    ignoreIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Intent alwaysIgnoreIntent = new Intent(ctx, NotificationActionReceiver.class);
            alwaysIgnoreIntent.setAction(NotificationActionReceiver.ACTION_ALWAYS_IGNORE);
            alwaysIgnoreIntent.putExtra("notif_id", notifId);
            alwaysIgnoreIntent.putExtra("phone", number);
            PendingIntent alwaysIgnorePi = PendingIntent.getBroadcast(
                    ctx,
                    notifId + 3,
                    alwaysIgnoreIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .setContentTitle("Call Ended: " + displayLabel + " (" + durStr + ")")
                    .setContentText("Recording found. Save summary & follow-up with AI?")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .addAction(0, "Save with AI", savePi)
                    .addAction(0, "Ignore", ignorePi);

            if (clientObj == null) {
                builder.addAction(0, "Always Ignore", alwaysIgnorePi);
            }

            nm.notify(notifId, builder.build());
        } else if (clientObj != null) {
            // No recording found, but caller IS an existing LeadDesk client -> prompt quick voice/manual note
            int leadId = clientObj.optInt("id", -1);
            Intent openIntent = new Intent(ctx, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            openIntent.putExtra("voice_phone", number);
            openIntent.putExtra("voice_lead_id", leadId);

            PendingIntent openPi = PendingIntent.getActivity(
                    ctx,
                    notifId + 4,
                    openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .setContentTitle("Client Call: " + displayLabel + " (No recording)")
                    .setContentText("Tap to log a quick 10-sec Voice Note or callback date.")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(openPi)
                    .setAutoCancel(true);

            nm.notify(notifId, builder.build());
        }
    }

    public static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "Call Recording & AI Sync",
                    NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("Prompts to save non-ignored client calls with AI");
            nm.createNotificationChannel(ch);
        }
    }
}
