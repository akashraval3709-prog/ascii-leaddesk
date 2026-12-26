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
  getPendingVoicePrompt: () => Promise<{ phone?: string; leadId?: number } | null>;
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
  downloadAndInstallApk: (opts: { url: string }) => Promise<{
    started?: boolean;
    needsInstallPermission?: boolean;
  }>;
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

export async function consumePendingVoicePrompt(): Promise<{ phone?: string; leadId?: number } | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  try {
    return await plugin.getPendingVoicePrompt();
  } catch {
    return null;
  }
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

export async function installNativeApkUpdate(
  url: string
): Promise<{ started?: boolean; needsInstallPermission?: boolean } | null> {
  const plugin = getCallWatcherPlugin();
  if (!plugin) return null;
  return await plugin.downloadAndInstallApk({ url });
}
