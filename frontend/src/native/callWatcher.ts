import { IgnoredNumber, Lead } from "../types";

export interface NativeCallWatcherStatus {
  supported: boolean;
  hasPhoneStatePermission: boolean;
  hasCallLogPermission: boolean;
  hasContactsPermission: boolean;
  hasNotificationPermission: boolean;
  hasAllFilesAccess: boolean;
  contactsAutoImported: boolean;
  recordingFolderPath: string | null;
  detectedSampleFiles: number;
  ignoredCount: number;
  backendBaseUrl: string;
}

export interface ImportedContactItem {
  phone: string;
  label: string;
}

export interface RecentRecordingItem {
  path: string;
  name: string;
  sizeBytes: number;
  lastModifiedMs: number;
  guessedPhone: string;
}

export interface ApkInstallResult {
  started?: boolean;
  installed?: boolean;
  failed?: boolean;
  canceled?: boolean;
  status?: number;
  signatureMismatch?: boolean;
  errorMessage?: string;
  needsInstallPermission?: boolean;
}

export interface ApkDownloadProgressEvent {
  phase: "downloading" | "installing";
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

interface CallWatcherPlugin {
  getStatus: () => Promise<NativeCallWatcherStatus>;
  requestPermissions: () => Promise<NativeCallWatcherStatus>;
  openAllFilesSettings: () => Promise<void>;
  importContacts: () => Promise<{ contacts: ImportedContactItem[] }>;
  syncIgnoreList: (opts: { numbers: { phone: string; phone_normalized: string; label?: string | null }[] }) => Promise<void>;
  getIgnoreList: () => Promise<{ numbers: { phone: string; phone_normalized: string; label?: string | null }[] }>;
  syncClientPhones: (opts: { clients: { id: number; business_name: string; phone: string }[] }) => Promise<void>;
  setRecordingFolder: (opts: { path: string }) => Promise<{ path: string; fileCount: number }>;
  setBackendBaseUrl: (opts: { url: string }) => Promise<void>;
  setAuthToken?: (opts: { token: string }) => Promise<void>;
  getPendingVoicePrompt: () => Promise<{ phone?: string; leadId?: number; filePath?: string } | null>;
  listRecentRecordings: (opts: { limit: number }) => Promise<{ recordings: RecentRecordingItem[] }>;
  readRecordingFile: (opts: { path: string }) => Promise<{
    base64: string;
    name: string;
    sizeBytes: number;
    mimeType: string;
  }>;
  processRecordingInBackground: (opts: {
    path: string;
    phone?: string;
    durationSeconds?: number;
  }) => Promise<{ started: boolean }>;
  diagnoseLastCall: () => Promise<{
    detectedAudioCount?: number;
    number?: string;
    durationSeconds?: number;
    ignored?: boolean;
    matchedRecording?: string;
    error?: string;
  }>;
  sendTestNotification: () => Promise<void>;
  getAppVersion: () => Promise<{ versionCode: number; versionName: string }>;
  downloadAndInstallApk: (opts: { url: string }) => Promise<ApkInstallResult>;
  addListener?: (
    eventName: string,
    listener: (event: ApkDownloadProgressEvent) => void
  ) => Promise<{ remove: () => Promise<void> }>;
}

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: {
        CallWatcher?: CallWatcherPlugin;
      };
    };
  }
}

export function getCallWatcherPlugin(): CallWatcherPlugin | null {
  if (typeof window === "undefined") return null;
  return window.Capacitor?.Plugins?.CallWatcher || null;
}

export function isAndroidNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = window.Capacitor;
  if (!cap) return false;
  if (cap.isNativePlatform && cap.isNativePlatform()) {
    return (cap.getPlatform ? cap.getPlatform() : "android") === "android";
  }
  return Boolean(cap.Plugins?.CallWatcher);
}

export async function getNativeWatcherStatus(): Promise<NativeCallWatcherStatus | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  try {
    return await plugin.getStatus();
  } catch {
    return null;
  }
}

export async function requestNativePermissions(): Promise<NativeCallWatcherStatus | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  return await plugin.requestPermissions();
}

export async function openNativeAllFilesSettings(): Promise<void> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return;
  await plugin.openAllFilesSettings();
}

export async function importAndroidContacts(): Promise<ImportedContactItem[]> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return [];
  const res = await plugin.importContacts();
  return res?.contacts || [];
}

export async function syncIgnoreListToAndroid(items: IgnoredNumber[]): Promise<void> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return;
  try {
    await plugin.syncIgnoreList({
      numbers: items.map((i) => ({
        phone: i.phone,
        phone_normalized: i.phone_normalized,
        label: i.label,
      })),
    });
  } catch {
    // Ignore native sync failures on web
  }
}

export async function getAndroidIgnoreList(): Promise<
  { phone: string; phone_normalized: string; label?: string | null }[]
> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return [];
  try {
    const res = await plugin.getIgnoreList();
    return res?.numbers || [];
  } catch {
    return [];
  }
}

export async function syncClientsToAndroid(leads: Lead[]): Promise<void> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return;
  try {
    await plugin.syncClientPhones({
      clients: leads.map((l) => ({
        id: l.id,
        business_name: l.business_name,
        phone: l.phone,
      })),
    });
  } catch {
    // Ignore native sync failures on web
  }
}

export async function setNativeRecordingFolder(path: string): Promise<{ path: string; fileCount: number } | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  return await plugin.setRecordingFolder({ path });
}

export async function setNativeBackendUrl(url: string): Promise<void> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return;
  try {
    await plugin.setBackendBaseUrl({ url });
  } catch {
    // Ignore
  }
}

export async function consumePendingVoicePrompt(): Promise<{
  phone?: string;
  leadId?: number;
  filePath?: string;
} | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  try {
    return await plugin.getPendingVoicePrompt();
  } catch {
    return null;
  }
}

export async function listRecentPhoneRecordings(limit = 25): Promise<RecentRecordingItem[]> {
  const plugin = getCallWatcherPlugin();
  if (!plugin || !plugin.listRecentRecordings) return [];
  try {
    const res = await plugin.listRecentRecordings({ limit });
    return res?.recordings || [];
  } catch {
    return [];
  }
}

export async function readPhoneRecordingAsBlob(path: string): Promise<{
  blob: Blob;
  name: string;
  sizeBytes: number;
} | { largeFile: true; sizeBytes: number }> {
  const plugin = getCallWatcherPlugin();
  if (!plugin || !plugin.readRecordingFile) {
    throw new Error("Native recording reader unavailable; please update APK.");
  }
  try {
    const res = await plugin.readRecordingFile({ path });
    const bin = atob(res.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return {
      blob: new Blob([bytes], { type: res.mimeType || "audio/mp4" }),
      name: res.name,
      sizeBytes: res.sizeBytes,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("LARGE_FILE:")) {
      const sz = Number(msg.split("LARGE_FILE:")[1]) || 0;
      return { largeFile: true, sizeBytes: sz };
    }
    throw err;
  }
}

export async function processPhoneRecordingBackground(params: {
  path: string;
  phone?: string;
  durationSeconds?: number;
}): Promise<boolean> {
  const plugin = getCallWatcherPlugin();
  if (!plugin || !plugin.processRecordingInBackground) return false;
  const res = await plugin.processRecordingInBackground({
    path: params.path,
    phone: params.phone || "",
    durationSeconds: params.durationSeconds || 0,
  });
  return Boolean(res?.started);
}

export async function diagnoseNativeLastCall() {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  return await plugin.diagnoseLastCall();
}

export async function sendNativeTestNotification(): Promise<void> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return;
  await plugin.sendTestNotification();
}

export async function getNativeAppVersion(): Promise<{ versionCode: number; versionName: string } | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  try {
    return await plugin.getAppVersion();
  } catch {
    return null;
  }
}

export async function installNativeApkUpdate(url: string): Promise<ApkInstallResult | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  return await plugin.downloadAndInstallApk({ url });
}

export async function syncAuthTokenToAndroid(token: string): Promise<void> {
  const plugin = getCallWatcherPlugin();
  if (!plugin || !plugin.setAuthToken) return;
  try {
    await plugin.setAuthToken({ token });
  } catch {
    // ignore on older APK builds
  }
}

export function onApkDownloadProgress(
  callback: (event: ApkDownloadProgressEvent) => void
): () => void {
  const plugin = getCallWatcherPlugin();
  if (!plugin || !plugin.addListener) return () => {};
  let removed = false;
  let handle: { remove: () => Promise<void> } | null = null;
  plugin
    .addListener("apkDownloadProgress", callback)
    .then((h) => {
      if (removed) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});
  return () => {
    removed = true;
    handle?.remove().catch(() => {});
  };
}
