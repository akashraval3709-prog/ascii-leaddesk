package com.asciiwebstudio.leaddesk;

import android.Manifest;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.CallLog;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.util.Base64;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executors;

@CapacitorPlugin(
        name = "CallWatcher",
        permissions = {
                @Permission(
                        alias = "callPhone",
                        strings = {
                                Manifest.permission.READ_PHONE_STATE,
                                Manifest.permission.READ_CALL_LOG
                        }
                ),
                @Permission(
                        alias = "contacts",
                        strings = { Manifest.permission.READ_CONTACTS }
                ),
                @Permission(
                        alias = "storageLegacy",
                        strings = { Manifest.permission.READ_EXTERNAL_STORAGE }
                ),
                @Permission(
                        alias = "mediaAudio",
                        strings = { Manifest.permission.READ_MEDIA_AUDIO }
                ),
                @Permission(
                        alias = "notifications",
                        strings = { Manifest.permission.POST_NOTIFICATIONS }
                )
        }
)
public class CallWatcherPlugin extends Plugin {

    private boolean hasPerm(String perm) {
        return ContextCompat.checkSelfPermission(getContext(), perm) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasAllFilesAccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager() || hasPerm(Manifest.permission.READ_MEDIA_AUDIO);
        }
        return hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE);
    }

    private JSObject buildStatusObject() {
        JSObject obj = new JSObject();
        obj.put("supported", true);
        obj.put("hasPhoneStatePermission", hasPerm(Manifest.permission.READ_PHONE_STATE));
        obj.put("hasCallLogPermission", hasPerm(Manifest.permission.READ_CALL_LOG));
        obj.put("hasContactsPermission", hasPerm(Manifest.permission.READ_CONTACTS));
        boolean notifGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                || hasPerm(Manifest.permission.POST_NOTIFICATIONS);
        obj.put("hasNotificationPermission", notifGranted);
        obj.put("hasAllFilesAccess", hasAllFilesAccess());
        obj.put("contactsAutoImported", CallStore.isContactsAutoImported(getContext()));

        String folder = CallStore.getRecordingFolder(getContext());
        if (folder == null || folder.isEmpty()) {
            List<File> dirs = CallStore.getCandidateRecordingDirs(getContext());
            folder = dirs.isEmpty() ? "" : dirs.get(0).getAbsolutePath();
        }
        obj.put("recordingFolderPath", folder);
        obj.put("detectedSampleFiles", CallStore.countAudioFiles(getContext()));
        obj.put("ignoredCount", CallStore.getIgnoreCount(getContext()));
        obj.put("backendBaseUrl", CallStore.getBackendUrl(getContext()));
        return obj;
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        List<String> aliases = new ArrayList<>();
        if (!hasPerm(Manifest.permission.READ_PHONE_STATE) || !hasPerm(Manifest.permission.READ_CALL_LOG)) {
            aliases.add("callPhone");
        }
        if (!hasPerm(Manifest.permission.READ_CONTACTS)) {
            aliases.add("contacts");
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (!hasPerm(Manifest.permission.POST_NOTIFICATIONS)) {
                aliases.add("notifications");
            }
            if (!hasPerm(Manifest.permission.READ_MEDIA_AUDIO)) {
                aliases.add("mediaAudio");
            }
        } else {
            if (!hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE)) {
                aliases.add("storageLegacy");
            }
        }

        if (aliases.isEmpty()) {
            call.resolve(buildStatusObject());
            return;
        }
        requestPermissionForAliases(aliases.toArray(new String[0]), call, "permsCallback");
    }

    @PermissionCallback
    private void permsCallback(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void openAllFilesSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && getActivity() != null) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(intent);
                call.resolve();
                return;
            } catch (Exception e) {
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                    getActivity().startActivity(intent);
                    call.resolve();
                    return;
                } catch (Exception ignored) {}
            }
        }
        // Android 10 and below: request READ_EXTERNAL_STORAGE cleanly via Capacitor permission callback
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            if (!hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE)) {
                requestPermissionForAliases(new String[]{"storageLegacy"}, call, "permsCallback");
                return;
            }
            if (getActivity() != null) {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(intent);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void importContacts(PluginCall call) {
        if (!hasPerm(Manifest.permission.READ_CONTACTS)) {
            call.reject("Contacts permission not granted.");
            return;
        }
        JSArray arr = new JSArray();
        JSONArray localArr = new JSONArray();
        Set<String> seen = new HashSet<>();

        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    new String[]{
                            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                            ContactsContract.CommonDataKinds.Phone.NUMBER
                    },
                    null,
                    null,
                    null
            );
            if (cursor != null) {
                int nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                int numIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                while (cursor.moveToNext()) {
                    String name = nameIdx >= 0 ? cursor.getString(nameIdx) : "";
                    String num = numIdx >= 0 ? cursor.getString(numIdx) : "";
                    String norm = CallStore.normalizePhone(num);
                    if (norm.length() < 7 || seen.contains(norm)) continue;
                    seen.add(norm);

                    JSObject row = new JSObject();
                    row.put("phone", num.trim());
                    row.put("label", (name != null && !name.trim().isEmpty()) ? name.trim() : num.trim());
                    arr.put(row);

                    JSONObject jRow = new JSONObject();
                    jRow.put("phone", num.trim());
                    jRow.put("phone_normalized", norm);
                    jRow.put("label", row.getString("label"));
                    localArr.put(jRow);
                }
            }
            for (int i = 0; i < localArr.length(); i++) {
                JSONObject item = localArr.optJSONObject(i);
                if (item != null) {
                    CallStore.addIgnoredNumber(
                            getContext(),
                            item.optString("phone"),
                            item.optString("label")
                    );
                }
            }
            CallStore.setContactsAutoImported(getContext(), true);
        } catch (Exception e) {
            call.reject("Failed to read contacts: " + e.getMessage());
            return;
        } finally {
            if (cursor != null) cursor.close();
        }

        JSObject res = new JSObject();
        res.put("contacts", arr);
        call.resolve(res);
    }

    @PluginMethod
    public void syncIgnoreList(PluginCall call) {
        JSArray numbers = call.getArray("numbers");
        CallStore.replaceIgnoreMap(getContext(), numbers);
        call.resolve();
    }

    @PluginMethod
    public void getIgnoreList(PluginCall call) {
        JSArray arr = new JSArray();
        JSONObject map = CallStore.getIgnoreMap(getContext());
        java.util.Iterator<String> keys = map.keys();
        while (keys.hasNext()) {
            String norm = keys.next();
            String label = map.optString(norm, norm);
            JSObject row = new JSObject();
            row.put("phone", label != null && label.replaceAll("\\D+", "").length() >= 7 ? label : norm);
            row.put("phone_normalized", norm);
            row.put("label", label);
            arr.put(row);
        }
        JSObject res = new JSObject();
        res.put("numbers", arr);
        call.resolve(res);
    }

    @PluginMethod
    public void syncClientPhones(PluginCall call) {
        JSArray clients = call.getArray("clients");
        CallStore.replaceClients(getContext(), clients);
        call.resolve();
    }

    @PluginMethod
    public void setRecordingFolder(PluginCall call) {
        String path = call.getString("path", "");
        CallStore.setRecordingFolder(getContext(), path);
        JSObject res = new JSObject();
        res.put("path", path);
        res.put("fileCount", CallStore.countAudioFiles(getContext()));
        call.resolve(res);
    }

    @PluginMethod
    public void setBackendBaseUrl(PluginCall call) {
        String url = call.getString("url", "");
        CallStore.setBackendUrl(getContext(), url);
        call.resolve();
    }

    @PluginMethod
    public void getPendingVoicePrompt(PluginCall call) {
        JSONObject pending = CallStore.consumePendingVoicePrompt(getContext());
        if (pending == null) {
            call.resolve(null);
            return;
        }
        JSObject out = new JSObject();
        if (pending.has("phone")) out.put("phone", pending.optString("phone"));
        if (pending.has("leadId")) out.put("leadId", pending.optInt("leadId"));
        if (pending.has("filePath")) out.put("filePath", pending.optString("filePath"));
        call.resolve(out);
    }

    @PluginMethod
    public void listRecentRecordings(PluginCall call) {
        int limit = call.getInt("limit", 25);
        List<File> files = CallStore.listRecentAudioFiles(getContext(), Math.max(1, Math.min(50, limit)));

        // Load recent CallLog entries to match recording timestamps to caller numbers
        List<long[]> recentCalls = new ArrayList<>();
        List<String> recentNumbers = new ArrayList<>();
        if (hasPerm(Manifest.permission.READ_CALL_LOG)) {
            Cursor c = null;
            try {
                c = getContext().getContentResolver().query(
                        CallLog.Calls.CONTENT_URI,
                        new String[]{CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.DURATION},
                        null,
                        null,
                        CallLog.Calls.DATE + " DESC"
                );
                int count = 0;
                while (c != null && c.moveToNext() && count < 100) {
                    count++;
                    String num = c.getString(0);
                    long startMs = c.getLong(1);
                    long durMs = c.getLong(2) * 1000L;
                    if (num != null && !num.trim().isEmpty()) {
                        recentCalls.add(new long[]{startMs, startMs + durMs});
                        recentNumbers.add(num.trim());
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (c != null) c.close();
            }
        }

        JSArray arr = new JSArray();
        for (File f : files) {
            JSObject item = new JSObject();
            item.put("path", f.getAbsolutePath());
            item.put("name", f.getName());
            item.put("sizeBytes", f.length());
            long modMs = f.lastModified();
            item.put("lastModifiedMs", modMs);

            String guessedPhone = "";
            String digits = f.getName().replaceAll("\\D+", "");
            if (digits.length() >= 10 && digits.length() <= 13) {
                guessedPhone = CallStore.normalizePhone(digits);
            }
            if (guessedPhone.isEmpty()) {
                long bestDiff = 90_000L;
                for (int i = 0; i < recentCalls.size(); i++) {
                    long[] win = recentCalls.get(i);
                    if (modMs >= win[0] - 15_000L && modMs <= win[1] + 90_000L) {
                        long diff = Math.abs(modMs - win[1]);
                        if (diff < bestDiff) {
                            bestDiff = diff;
                            guessedPhone = recentNumbers.get(i);
                        }
                    }
                }
            }
            item.put("guessedPhone", guessedPhone);
            arr.put(item);
        }

        JSObject out = new JSObject();
        out.put("recordings", arr);
        call.resolve(out);
    }

    @PluginMethod
    public void readRecordingFile(PluginCall call) {
        String path = call.getString("path", "");
        if (path == null || path.trim().isEmpty()) {
            call.reject("Missing recording file path.");
            return;
        }
        File file = new File(path);
        if (!file.exists() || !file.isFile()) {
            call.reject("Recording file not found on device.");
            return;
        }
        long maxBytes = 25L * 1024L * 1024L;
        if (file.length() > maxBytes) {
            call.reject("LARGE_FILE:" + file.length());
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            try (FileInputStream fis = new FileInputStream(file);
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[32_768];
                int read;
                while ((read = fis.read(buf)) != -1) {
                    baos.write(buf, 0, read);
                }
                String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                JSObject out = new JSObject();
                out.put("base64", b64);
                out.put("name", file.getName());
                out.put("sizeBytes", file.length());
                out.put("mimeType", guessAudioMime(file.getName()));
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Failed to read recording: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void processRecordingInBackground(PluginCall call) {
        String path = call.getString("path", "");
        String phone = call.getString("phone", "");
        int duration = call.getInt("durationSeconds", 0);
        if (path == null || path.trim().isEmpty()) {
            call.reject("Missing file path.");
            return;
        }
        File f = new File(path);
        if (!f.exists() || !f.isFile()) {
            call.reject("Recording file not found on device.");
            return;
        }
        Intent svc = new Intent(getContext(), CallUploadService.class);
        svc.putExtra("phone", phone != null ? phone : "");
        svc.putExtra("duration_seconds", duration);
        svc.putExtra("file_path", f.getAbsolutePath());
        svc.putExtra("lead_id", -1);
        svc.putExtra("notif_id", (int) (System.currentTimeMillis() & 0xffff));
        ContextCompat.startForegroundService(getContext(), svc);
        JSObject out = new JSObject();
        out.put("started", true);
        call.resolve(out);
    }

    @PluginMethod
    public void setAuthToken(PluginCall call) {
        String token = call.getString("token", "");
        CallStore.setAuthToken(getContext(), token != null ? token : "");
        JSObject out = new JSObject();
        out.put("saved", true);
        call.resolve(out);
    }

    private static String guessAudioMime(String name) {
        String lower = name == null ? "" : name.toLowerCase();
        if (lower.endsWith(".awb")) return "audio/amr-wb";
        if (lower.endsWith(".amr")) return "audio/amr";
        if (lower.endsWith(".3gp")) return "audio/3gpp";
        if (lower.endsWith(".mp3")) return "audio/mp3";
        if (lower.endsWith(".m4a")) return "audio/m4a";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".aac")) return "audio/aac";
        if (lower.endsWith(".opus")) return "audio/opus";
        return "audio/mp4";
    }

    @PluginMethod
    public void diagnoseLastCall(PluginCall call) {
        JSObject out = new JSObject();
        out.put("detectedAudioCount", CallStore.countAudioFiles(getContext()));
        if (!hasPerm(Manifest.permission.READ_CALL_LOG)) {
            out.put("error", "READ_CALL_LOG permission not granted");
            call.resolve(out);
            return;
        }
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(
                    CallLog.Calls.CONTENT_URI,
                    new String[]{CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.DURATION},
                    null,
                    null,
                    CallLog.Calls.DATE + " DESC"
            );
            if (cursor != null && cursor.moveToFirst()) {
                String number = cursor.getString(0);
                long dateMs = cursor.getLong(1);
                long durSec = cursor.getLong(2);
                boolean ignored = CallStore.isIgnored(getContext(), number);
                File rec = CallStore.findMatchingRecording(getContext(), number, dateMs, dateMs + durSec * 1000L);
                out.put("number", number != null ? number : "");
                out.put("durationSeconds", durSec);
                out.put("ignored", ignored);
                out.put("matchedRecording", rec != null ? rec.getAbsolutePath() : "");
            } else {
                out.put("error", "No calls found in CallLog");
            }
        } catch (Exception e) {
            out.put("error", e.getMessage());
        } finally {
            if (cursor != null) cursor.close();
        }
        call.resolve(out);
    }

    @PluginMethod
    public void sendTestNotification(PluginCall call) {
        CallReceiver.ensureChannel(getContext());
        NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            NotificationCompat.Builder b = new NotificationCompat.Builder(getContext(), CallReceiver.CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .setContentTitle("ASCII LeadDesk Test Alert")
                    .setContentText("Notifications work! Audio files detected: " + CallStore.countAudioFiles(getContext()))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true);
            nm.notify(7771, b.build());
        }
        call.resolve();
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        JSObject out = new JSObject();
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
            out.put("versionCode", code);
            out.put("versionName", info.versionName != null ? info.versionName : "1.0");
        } catch (Exception e) {
            out.put("versionCode", 1);
            out.put("versionName", "1.0");
        }
        call.resolve(out);
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String apkUrl = call.getString("url", "");
        if (apkUrl == null || apkUrl.trim().isEmpty()) {
            call.reject("Missing APK URL");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent permIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                permIntent.setData(Uri.parse("package:" + getContext().getPackageName()));
                if (getActivity() != null) {
                    getActivity().startActivity(permIntent);
                }
            } catch (Exception ignored) {}
            JSObject res = new JSObject();
            res.put("needsInstallPermission", true);
            call.resolve(res);
            return;
        }

        Executors.newSingleThreadExecutor().execute(() -> {
            HttpURLConnection conn = null;
            try {
                String currentUrl = apkUrl.trim();
                for (int redirects = 0; redirects < 5; redirects++) {
                    conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(30_000);
                    conn.setReadTimeout(120_000);
                    int code = conn.getResponseCode();
                    if (code == HttpURLConnection.HTTP_MOVED_TEMP
                            || code == HttpURLConnection.HTTP_MOVED_PERM
                            || code == 307
                            || code == 308) {
                        String next = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (next == null || next.isEmpty()) break;
                        currentUrl = next;
                        continue;
                    }
                    break;
                }

                if (conn == null || conn.getResponseCode() >= 400) {
                    call.reject("Download failed (" + (conn != null ? conn.getResponseCode() : 0) + ")");
                    return;
                }

                File outFile = new File(getContext().getCacheDir(), "ascii-leaddesk-update.apk");
                File tmpFile = new File(getContext().getCacheDir(), "ascii-leaddesk-update.apk.tmp");
                if (tmpFile.exists()) tmpFile.delete();
                if (outFile.exists()) outFile.delete();

                long totalBytes = conn.getContentLengthLong();
                long estTotal = totalBytes > 0 ? totalBytes : 5_000_000L;

                JSObject initProg = new JSObject();
                initProg.put("phase", "downloading");
                initProg.put("percent", 1);
                initProg.put("downloadedBytes", 0);
                initProg.put("totalBytes", totalBytes);
                notifyListeners("apkDownloadProgress", initProg);

                try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(tmpFile)) {
                    byte[] buf = new byte[16384];
                    int read;
                    long downloaded = 0;
                    int lastPercent = 1;
                    long lastEmitMs = 0L;
                    while ((read = is.read(buf)) != -1) {
                        fos.write(buf, 0, read);
                        downloaded += read;
                        int pct = (int) Math.min(totalBytes > 0 ? 99 : 95, Math.max(1, (downloaded * 100L) / estTotal));
                        long now = System.currentTimeMillis();
                        if (pct >= lastPercent + 2 || (now - lastEmitMs) >= 180L) {
                            lastPercent = pct;
                            lastEmitMs = now;
                            JSObject prog = new JSObject();
                            prog.put("phase", "downloading");
                            prog.put("percent", pct);
                            prog.put("downloadedBytes", downloaded);
                            prog.put("totalBytes", totalBytes);
                            notifyListeners("apkDownloadProgress", prog);
                        }
                    }
                }
                if (tmpFile.length() < 500_000L || !tmpFile.renameTo(outFile)) {
                    call.reject("Downloaded APK file is incomplete (" + tmpFile.length() + " bytes).");
                    return;
                }

                JSObject instProg = new JSObject();
                instProg.put("phase", "installing");
                instProg.put("percent", 100);
                instProg.put("downloadedBytes", outFile.length());
                instProg.put("totalBytes", outFile.length());
                notifyListeners("apkDownloadProgress", instProg);

                // Use PackageInstaller.Session so we receive exact Android failure codes (e.g. signature mismatch)
                try {
                    PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
                    PackageInstaller.SessionParams params =
                            new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                    int sessionId = installer.createSession(params);
                    PackageInstaller.Session session = null;
                    try {
                        session = installer.openSession(sessionId);
                        try (FileInputStream fis = new FileInputStream(outFile);
                             OutputStream sos = session.openWrite("ascii-leaddesk-update", 0, outFile.length())) {
                            byte[] buf = new byte[32768];
                            int r;
                            while ((r = fis.read(buf)) != -1) {
                                sos.write(buf, 0, r);
                            }
                            session.fsync(sos);
                        }

                        final String action = getContext().getPackageName() + ".ACTION_APK_INSTALL_RESULT_" + sessionId;
                        final BroadcastReceiver installReceiver = new BroadcastReceiver() {
                            @Override
                            public void onReceive(Context context, Intent intent) {
                                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                                    Intent confirmIntent = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                                    if (confirmIntent != null) {
                                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                        context.startActivity(confirmIntent);
                                    }
                                    return;
                                }
                                try {
                                    getContext().unregisterReceiver(this);
                                } catch (Exception ignored) {}

                                if (status == PackageInstaller.STATUS_SUCCESS) {
                                    JSObject res = new JSObject();
                                    res.put("started", true);
                                    res.put("installed", true);
                                    call.resolve(res);
                                } else {
                                    String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                                    boolean sigMismatch = status == PackageInstaller.STATUS_FAILURE_CONFLICT
                                            || (msg != null && (msg.contains("INCOMPATIBLE") || msg.contains("SIGNATURES")));
                                    JSObject res = new JSObject();
                                    res.put("failed", true);
                                    res.put("status", status);
                                    res.put("signatureMismatch", sigMismatch);
                                    res.put("errorMessage", msg != null ? msg : "Install failed (code " + status + ")");
                                    call.resolve(res);
                                }
                            }
                        };

                        IntentFilter filter = new IntentFilter(action);
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            getContext().registerReceiver(installReceiver, filter, Context.RECEIVER_EXPORTED);
                        } else {
                            getContext().registerReceiver(installReceiver, filter);
                        }

                        Intent callbackIntent = new Intent(action);
                        callbackIntent.setPackage(getContext().getPackageName());
                        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            flags |= PendingIntent.FLAG_MUTABLE;
                        }
                        PendingIntent pi = PendingIntent.getBroadcast(getContext(), sessionId, callbackIntent, flags);
                        session.commit(pi.getIntentSender());
                        session.close();
                    } catch (Exception commitErr) {
                        if (session != null) {
                            try { session.abandon(); } catch (Exception ignored) {}
                        }
                        throw commitErr;
                    }
                } catch (Exception sessionErr) {
                    // Fallback to standard PackageInstaller viewer
                    Uri contentUri = FileProvider.getUriForFile(
                            getContext(),
                            getContext().getPackageName() + ".fileprovider",
                            outFile
                    );
                    Intent installIntent = new Intent(Intent.ACTION_VIEW);
                    installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                    installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(installIntent);

                    JSObject res = new JSObject();
                    res.put("started", true);
                    call.resolve(res);
                }
            } catch (Exception e) {
                call.reject("Update download failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }
}
