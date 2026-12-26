package com.asciiwebstudio.leaddesk;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.ContactsContract;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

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
import java.util.HashSet;
import java.util.List;
import java.util.Set;

@CapacitorPlugin(
        name = "CallWatcher",
        permissions = {
                @Permission(
                        alias = "callWatcherPerms",
                        strings = {
                                Manifest.permission.READ_PHONE_STATE,
                                Manifest.permission.READ_CALL_LOG,
                                Manifest.permission.READ_CONTACTS
                        }
                )
        }
)
public class CallWatcherPlugin extends Plugin {

    private boolean hasPerm(String perm) {
        return ContextCompat.checkSelfPermission(getContext(), perm) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasAllFilesAccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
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
        java.util.List<String> needed = new java.util.ArrayList<>();
        if (!hasPerm(Manifest.permission.READ_PHONE_STATE)) {
            needed.add(Manifest.permission.READ_PHONE_STATE);
        }
        if (!hasPerm(Manifest.permission.READ_CALL_LOG)) {
            needed.add(Manifest.permission.READ_CALL_LOG);
        }
        if (!hasPerm(Manifest.permission.READ_CONTACTS)) {
            needed.add(Manifest.permission.READ_CONTACTS);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && !hasPerm(Manifest.permission.POST_NOTIFICATIONS)) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && !hasPerm(Manifest.permission.READ_MEDIA_AUDIO)) {
            needed.add(Manifest.permission.READ_MEDIA_AUDIO);
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                && !hasPerm(Manifest.permission.READ_EXTERNAL_STORAGE)) {
            needed.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        }

        if (needed.isEmpty()) {
            call.resolve(buildStatusObject());
            return;
        }
        requestPermissionForAliases(new String[]{"callWatcherPerms"}, call, "permsCallback");
        // Also request Android 13+ notification/media permissions via ActivityCompat
        if (getActivity() != null) {
            androidx.core.app.ActivityCompat.requestPermissions(
                    getActivity(),
                    needed.toArray(new String[0]),
                    9012
            );
        }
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
            } catch (Exception e) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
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
            // Merge into existing local ignore map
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
}
