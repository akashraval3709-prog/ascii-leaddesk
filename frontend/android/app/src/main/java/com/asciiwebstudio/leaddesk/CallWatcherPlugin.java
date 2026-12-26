package com.asciiwebstudio.leaddesk;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.CallLog;
import android.provider.ContactsContract;
import android.provider.Settings;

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

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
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
        call.resolve(out);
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
                try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(outFile)) {
                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = is.read(buf)) != -1) {
                        fos.write(buf, 0, read);
                    }
                }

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
            } catch (Exception e) {
                call.reject("Update download failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }
}
