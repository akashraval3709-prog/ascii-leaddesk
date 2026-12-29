package com.asciiwebstudio.leaddesk;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.os.Environment;
import android.provider.MediaStore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import java.util.Set;

public final class CallStore {
    private static final String PREFS = "ascii_leaddesk_native_prefs";
    private static final String KEY_IGNORE = "ignore_numbers_map";
    private static final String KEY_CLIENTS = "client_phones_map";
    private static final String KEY_FOLDER = "recording_folder";
    private static final String KEY_BACKEND = "backend_base_url";
    private static final String KEY_AUTH_TOKEN = "auth_jwt_token";
    private static final String KEY_CONTACTS_IMPORTED = "contacts_auto_imported";
    private static final String KEY_LAST_CALL_TS = "last_processed_call_ts";
    private static final String KEY_LAST_STATE = "last_phone_state";
    private static final String KEY_PENDING_VOICE_PHONE = "pending_voice_phone";
    private static final String KEY_PENDING_VOICE_LEAD_ID = "pending_voice_lead_id";
    private static final String KEY_PENDING_VOICE_FILE = "pending_voice_file";

    public static final String DEFAULT_BACKEND_URL = "https://ascii-leaddesk-api.onrender.com";

    private CallStore() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String normalizePhone(String raw) {
        if (raw == null) return "";
        String digits = raw.replaceAll("\\D+", "");
        if (digits.length() >= 10) {
            return digits.substring(digits.length() - 10);
        }
        return digits;
    }

    public static String getBackendUrl(Context ctx) {
        String val = prefs(ctx).getString(KEY_BACKEND, DEFAULT_BACKEND_URL);
        if (val == null || val.trim().isEmpty()) return DEFAULT_BACKEND_URL;
        return val.replaceAll("/+$", "");
    }

    public static void setBackendUrl(Context ctx, String url) {
        if (url == null || url.trim().isEmpty()) return;
        prefs(ctx).edit().putString(KEY_BACKEND, url.trim().replaceAll("/+$", "")).apply();
    }

    public static String getAuthToken(Context ctx) {
        String val = prefs(ctx).getString(KEY_AUTH_TOKEN, "");
        return val == null ? "" : val.trim();
    }

    public static void setAuthToken(Context ctx, String token) {
        prefs(ctx).edit().putString(KEY_AUTH_TOKEN, token == null ? "" : token.trim()).apply();
    }

    public static boolean isContactsAutoImported(Context ctx) {
        return prefs(ctx).getBoolean(KEY_CONTACTS_IMPORTED, false);
    }

    public static void setContactsAutoImported(Context ctx, boolean imported) {
        prefs(ctx).edit().putBoolean(KEY_CONTACTS_IMPORTED, imported).apply();
    }

    public static String getRecordingFolder(Context ctx) {
        return prefs(ctx).getString(KEY_FOLDER, "");
    }

    public static void setRecordingFolder(Context ctx, String path) {
        prefs(ctx).edit().putString(KEY_FOLDER, path == null ? "" : path.trim()).apply();
    }

    public static long getLastProcessedCallTs(Context ctx) {
        return prefs(ctx).getLong(KEY_LAST_CALL_TS, 0L);
    }

    public static void setLastProcessedCallTs(Context ctx, long ts) {
        prefs(ctx).edit().putLong(KEY_LAST_CALL_TS, ts).apply();
    }

    public static String getLastPhoneState(Context ctx) {
        return prefs(ctx).getString(KEY_LAST_STATE, "");
    }

    public static void setLastPhoneState(Context ctx, String state) {
        prefs(ctx).edit().putString(KEY_LAST_STATE, state == null ? "" : state).apply();
    }

    public static void setPendingVoicePrompt(Context ctx, String phone, int leadId) {
        setPendingVoicePrompt(ctx, phone, leadId, null);
    }

    public static void setPendingVoicePrompt(Context ctx, String phone, int leadId, String filePath) {
        prefs(ctx).edit()
                .putString(KEY_PENDING_VOICE_PHONE, phone == null ? "" : phone)
                .putInt(KEY_PENDING_VOICE_LEAD_ID, leadId)
                .putString(KEY_PENDING_VOICE_FILE, filePath == null ? "" : filePath)
                .apply();
    }

    public static JSONObject consumePendingVoicePrompt(Context ctx) {
        SharedPreferences p = prefs(ctx);
        String phone = p.getString(KEY_PENDING_VOICE_PHONE, "");
        int leadId = p.getInt(KEY_PENDING_VOICE_LEAD_ID, -1);
        String filePath = p.getString(KEY_PENDING_VOICE_FILE, "");
        if ((phone == null || phone.isEmpty()) && leadId <= 0 && (filePath == null || filePath.isEmpty())) {
            return null;
        }
        p.edit()
                .remove(KEY_PENDING_VOICE_PHONE)
                .remove(KEY_PENDING_VOICE_LEAD_ID)
                .remove(KEY_PENDING_VOICE_FILE)
                .apply();
        JSONObject obj = new JSONObject();
        try {
            if (phone != null && !phone.isEmpty()) obj.put("phone", phone);
            if (leadId > 0) obj.put("leadId", leadId);
            if (filePath != null && !filePath.isEmpty()) obj.put("filePath", filePath);
        } catch (Exception ignored) {}
        return obj;
    }

    public static synchronized JSONObject getIgnoreMap(Context ctx) {
        String raw = prefs(ctx).getString(KEY_IGNORE, "{}");
        try {
            return new JSONObject(raw == null ? "{}" : raw);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public static synchronized void replaceIgnoreMap(Context ctx, JSONArray items) {
        JSONObject map = new JSONObject();
        if (items != null) {
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String norm = item.optString("phone_normalized", "");
                if (norm.isEmpty()) norm = normalizePhone(item.optString("phone", ""));
                if (norm.length() < 7) continue;
                String label = item.optString("label", item.optString("phone", norm));
                try {
                    map.put(norm, label);
                } catch (Exception ignored) {}
            }
        }
        prefs(ctx).edit().putString(KEY_IGNORE, map.toString()).apply();
    }

    public static synchronized void addIgnoredNumber(Context ctx, String phone, String label) {
        String norm = normalizePhone(phone);
        if (norm.length() < 7) return;
        JSONObject map = getIgnoreMap(ctx);
        try {
            map.put(norm, (label != null && !label.isEmpty()) ? label : phone);
            prefs(ctx).edit().putString(KEY_IGNORE, map.toString()).apply();
        } catch (Exception ignored) {}
    }

    public static boolean isIgnored(Context ctx, String phone) {
        String norm = normalizePhone(phone);
        if (norm.length() < 7) return true;
        return getIgnoreMap(ctx).has(norm);
    }

    public static int getIgnoreCount(Context ctx) {
        return getIgnoreMap(ctx).length();
    }

    public static synchronized void replaceClients(Context ctx, JSONArray clients) {
        JSONObject map = new JSONObject();
        if (clients != null) {
            for (int i = 0; i < clients.length(); i++) {
                JSONObject c = clients.optJSONObject(i);
                if (c == null) continue;
                String norm = normalizePhone(c.optString("phone", ""));
                if (norm.length() < 7) continue;
                try {
                    map.put(norm, c);
                } catch (Exception ignored) {}
            }
        }
        prefs(ctx).edit().putString(KEY_CLIENTS, map.toString()).apply();
    }

    public static JSONObject findClient(Context ctx, String phone) {
        String norm = normalizePhone(phone);
        if (norm.length() < 7) return null;
        String raw = prefs(ctx).getString(KEY_CLIENTS, "{}");
        try {
            JSONObject map = new JSONObject(raw == null ? "{}" : raw);
            return map.optJSONObject(norm);
        } catch (Exception e) {
            return null;
        }
    }

    public static List<File> getCandidateRecordingDirs(Context ctx) {
        List<File> dirs = new ArrayList<>();
        String custom = getRecordingFolder(ctx);
        if (custom != null && !custom.isEmpty()) {
            File f = new File(custom);
            if (f.exists() && f.isDirectory()) dirs.add(f);
        }
        File root = Environment.getExternalStorageDirectory();
        List<String> relPaths = Arrays.asList(
                "Recordings/Call",
                "Call",
                "Music/Recordings/Call Recordings",
                "Music/Recordings",
                "Recordings/Call Recordings",
                "Recordings",
                "MIUI/sound_recorder/call_rec",
                "Sounds/CallRecord",
                "Sounds",
                "ColorOS/CallRecord",
                "AudioRecorder/CallRecord"
        );
        for (String rel : relPaths) {
            File d = new File(root, rel);
            if (d.exists() && d.isDirectory()) {
                boolean dup = false;
                for (File existing : dirs) {
                    if (existing.getAbsolutePath().equals(d.getAbsolutePath())) {
                        dup = true;
                        break;
                    }
                }
                if (!dup) dirs.add(d);
            }
        }
        return dirs;
    }

    private static void collectAudioFiles(File dir, int depth, List<File> out) {
        if (dir == null || !dir.exists() || !dir.isDirectory() || depth > 3) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isFile() && isAudioFile(f.getName())) {
                out.add(f);
            } else if (f.isDirectory() && depth < 3) {
                collectAudioFiles(f, depth + 1, out);
            }
        }
    }

    public static List<File> listRecentAudioFiles(Context ctx, int limit) {
        List<File> found = new ArrayList<>();
        Set<String> seen = new java.util.HashSet<>();
        for (File dir : getCandidateRecordingDirs(ctx)) {
            List<File> batch = new ArrayList<>();
            collectAudioFiles(dir, 0, batch);
            for (File f : batch) {
                if (f.length() >= 1024 && seen.add(f.getAbsolutePath())) {
                    found.add(f);
                }
            }
        }
        for (File f : queryMediaStoreRecordings(ctx, 0L, Long.MAX_VALUE)) {
            if (f.length() >= 1024 && seen.add(f.getAbsolutePath())) {
                found.add(f);
            }
        }
        found.sort((a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        if (found.size() > limit) {
            return new ArrayList<>(found.subList(0, limit));
        }
        return found;
    }

    public static int countAudioFiles(Context ctx) {
        return listRecentAudioFiles(ctx, 500).size();
    }

    public static boolean isAudioFile(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase();
        return lower.endsWith(".awb")
                || lower.endsWith(".m4a")
                || lower.endsWith(".mp3")
                || lower.endsWith(".aac")
                || lower.endsWith(".amr")
                || lower.endsWith(".ogg")
                || lower.endsWith(".wav")
                || lower.endsWith(".3gp")
                || lower.endsWith(".opus");
    }

    private static List<File> queryMediaStoreRecordings(Context ctx, long minModMs, long maxModMs) {
        List<File> out = new ArrayList<>();
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    new String[]{
                            MediaStore.Audio.Media.DATA,
                            MediaStore.Audio.Media.DATE_MODIFIED,
                            MediaStore.Audio.Media.DISPLAY_NAME,
                            MediaStore.Audio.Media.SIZE
                    },
                    null,
                    null,
                    MediaStore.Audio.Media.DATE_MODIFIED + " DESC"
            );
            if (c != null) {
                int dataIdx = c.getColumnIndex(MediaStore.Audio.Media.DATA);
                int modIdx = c.getColumnIndex(MediaStore.Audio.Media.DATE_MODIFIED);
                int nameIdx = c.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME);
                int sizeIdx = c.getColumnIndex(MediaStore.Audio.Media.SIZE);
                int checked = 0;
                while (c.moveToNext() && checked < 200) {
                    checked++;
                    String path = dataIdx >= 0 ? c.getString(dataIdx) : null;
                    String name = nameIdx >= 0 ? c.getString(nameIdx) : "";
                    long modSec = modIdx >= 0 ? c.getLong(modIdx) : 0L;
                    long modMs = modSec * 1000L;
                    long size = sizeIdx >= 0 ? c.getLong(sizeIdx) : 0L;
                    if (path == null || size < 1024) continue;
                    String lowerPath = path.toLowerCase();
                    String lowerName = name == null ? "" : name.toLowerCase();
                    boolean looksLikeCallRec = lowerName.endsWith(".awb")
                            || lowerName.endsWith(".amr")
                            || lowerPath.contains("record")
                            || lowerPath.contains("call");
                    if (!looksLikeCallRec) continue;
                    if (modMs >= minModMs && modMs <= maxModMs) {
                        File f = new File(path);
                        if (f.exists() && f.isFile()) out.add(f);
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return out;
    }

    public static File findMatchingRecording(Context ctx, String phone, long callStartMs, long callEndMs) {
        String norm = normalizePhone(phone);
        File best = null;
        long bestDiff = Long.MAX_VALUE;
        Set<String> seen = new java.util.HashSet<>();

        long winStart = callStartMs - 15_000L;
        long winEnd = callEndMs + 60_000L;

        List<File> candidates = new ArrayList<>();
        for (File dir : getCandidateRecordingDirs(ctx)) {
            collectAudioFiles(dir, 0, candidates);
        }
        candidates.addAll(queryMediaStoreRecordings(ctx, winStart, winEnd));

        for (File f : candidates) {
            if (!seen.add(f.getAbsolutePath())) continue;
            if (f.length() < 1024) continue;
            long mod = f.lastModified();
            String fileDigits = f.getName().replaceAll("\\D+", "");
            boolean phoneInName = !norm.isEmpty() && fileDigits.contains(norm);

            if (mod >= winStart && mod <= winEnd) {
                long diff = Math.abs(mod - callEndMs);
                if (phoneInName) diff = diff / 4;
                if (diff < bestDiff) {
                    bestDiff = diff;
                    best = f;
                }
            }
        }
        return best;
    }
}
