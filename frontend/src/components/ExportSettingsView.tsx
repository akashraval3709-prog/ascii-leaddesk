import React, { useEffect, useMemo, useState } from "react";
import {
  Bell,
  BellOff,
  CheckCircle2,
  Download,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Smartphone,
  Trash2,
  UserMinus,
  Users,
  WifiOff,
} from "lucide-react";
import {
  addIgnoredNumber,
  API_BASE_URL,
  bulkImportIgnoredNumbers,
  fetchIgnoreList,
  fetchRecordingStats,
  getBackendCsvExportUrl,
  purgeAllRecordings,
  removeIgnoredNumber,
} from "../api/client";
import {
  getNativeWatcherStatus,
  importAndroidContacts,
  isAndroidNativeApp,
  NativeCallWatcherStatus,
  openNativeAllFilesSettings,
  requestNativePermissions,
  setNativeBackendUrl,
  setNativeRecordingFolder,
  syncIgnoreListToAndroid,
} from "../native/callWatcher";
import { IgnoredNumber, Lead, RecordingStats } from "../types";
import { downloadLeadsCsvClient } from "../utils/csv";
import {
  isNotificationsSupported,
  requestNotificationPermission,
  sendTestNotification,
  setNotificationsEnabledPref,
} from "../utils/notifications";

const APK_DOWNLOAD_URL =
  "https://github.com/akashraval3709-prog/ascii-leaddesk/releases/latest/download/ascii-leaddesk.apk";
const RELEASES_PAGE_URL =
  "https://github.com/akashraval3709-prog/ascii-leaddesk/releases";

interface ExportSettingsViewProps {
  leads: Lead[];
  isOfflineCache: boolean;
  pendingSyncCount: number;
  isSyncing: boolean;
  onSyncNow: () => Promise<void>;
  notificationsEnabled: boolean;
  onNotificationsChange: (enabled: boolean) => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onRefreshLeads: () => Promise<void>;
}

export function ExportSettingsView({
  leads,
  isOfflineCache,
  pendingSyncCount,
  isSyncing,
  onSyncNow,
  notificationsEnabled,
  onNotificationsChange,
  canInstallPwa,
  onInstallPwa,
  onRefreshLeads,
}: ExportSettingsViewProps) {
  const [notifMsg, setNotifMsg] = useState<string | null>(null);
  const [downloadingServerCsv, setDownloadingServerCsv] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  // Ignore list state
  const [ignoreList, setIgnoreList] = useState<IgnoredNumber[]>([]);
  const [ignoreLoading, setIgnoreLoading] = useState(false);
  const [ignoreSearch, setIgnoreSearch] = useState("");
  const [newIgnorePhone, setNewIgnorePhone] = useState("");
  const [newIgnoreLabel, setNewIgnoreLabel] = useState("");
  const [ignoreMsg, setIgnoreMsg] = useState<string | null>(null);

  // Recording storage stats
  const [recStats, setRecStats] = useState<RecordingStats | null>(null);
  const [purgingAudio, setPurgingAudio] = useState(false);

  // Android native state
  const isAndroid = isAndroidNativeApp();
  const [nativeStatus, setNativeStatus] = useState<NativeCallWatcherStatus | null>(null);
  const [customFolder, setCustomFolder] = useState("");
  const [importingContacts, setImportingContacts] = useState(false);

  const supported = isNotificationsSupported();
  const permission = supported ? Notification.permission : "denied";

  useEffect(() => {
    loadIgnoreAndStats();
    if (isAndroid) {
      refreshNative();
    }
  }, [isAndroid]);

  async function loadIgnoreAndStats() {
    setIgnoreLoading(true);
    try {
      const [list, stats] = await Promise.all([fetchIgnoreList(), fetchRecordingStats()]);
      setIgnoreList(list);
      setRecStats(stats);
      await syncIgnoreListToAndroid(list);
    } catch {
      // ignore when offline
    } finally {
      setIgnoreLoading(false);
    }
  }

  async function refreshNative() {
    await setNativeBackendUrl(API_BASE_URL);
    const st = await getNativeWatcherStatus();
    if (st) {
      setNativeStatus(st);
      if (st.recordingFolderPath) setCustomFolder(st.recordingFolderPath);
    }
  }

  const filteredIgnored = useMemo(() => {
    const q = ignoreSearch.trim().toLowerCase();
    if (!q) return ignoreList;
    return ignoreList.filter(
      (item) =>
        item.phone.toLowerCase().includes(q) ||
        item.phone_normalized.includes(q) ||
        (item.label || "").toLowerCase().includes(q)
    );
  }, [ignoreList, ignoreSearch]);

  async function handleAddIgnore(e: React.FormEvent) {
    e.preventDefault();
    setIgnoreMsg(null);
    if (!newIgnorePhone.trim()) return;
    try {
      const created = await addIgnoredNumber(
        newIgnorePhone.trim(),
        newIgnoreLabel.trim() || null,
        "manual"
      );
      const next = [created, ...ignoreList.filter((i) => i.id !== created.id)];
      setIgnoreList(next);
      setNewIgnorePhone("");
      setNewIgnoreLabel("");
      await syncIgnoreListToAndroid(next);
      setIgnoreMsg("Added to Ignore List.");
    } catch (err) {
      setIgnoreMsg(err instanceof Error ? err.message : "Could not add number.");
    }
  }

  async function handleRemoveIgnore(item: IgnoredNumber) {
    setIgnoreMsg(null);
    try {
      await removeIgnoredNumber(item.id);
      const next = ignoreList.filter((i) => i.id !== item.id);
      setIgnoreList(next);
      await syncIgnoreListToAndroid(next);
      setIgnoreMsg(`Removed ${item.label || item.phone} from Ignore List.`);
    } catch (err) {
      setIgnoreMsg(err instanceof Error ? err.message : "Failed to remove number.");
    }
  }

  async function handleImportContacts() {
    setIgnoreMsg(null);
    setImportingContacts(true);
    try {
      await requestNativePermissions();
      const contacts = await importAndroidContacts();
      if (contacts.length === 0) {
        setIgnoreMsg("No contacts found or Contacts permission not granted.");
        return;
      }
      const res = await bulkImportIgnoredNumbers(
        contacts.map((c) => ({ phone: c.phone, label: c.label, source: "contacts_import" }))
      );
      await loadIgnoreAndStats();
      await refreshNative();
      setIgnoreMsg(`Imported ${res.added} new contacts (${res.total} total in Ignore List).`);
    } catch (err) {
      setIgnoreMsg(err instanceof Error ? err.message : "Contacts import failed.");
    } finally {
      setImportingContacts(false);
    }
  }

  async function handleSaveFolder() {
    if (!customFolder.trim()) return;
    const res = await setNativeRecordingFolder(customFolder.trim());
    if (res) {
      setIgnoreMsg(`Recording folder set (${res.fileCount} audio files detected).`);
      await refreshNative();
    }
  }

  async function handlePurgeRecordings() {
    setPurgingAudio(true);
    try {
      const res = await purgeAllRecordings();
      setRecStats({ count: 0, total_bytes: 0 });
      await onRefreshLeads();
      setExportMsg(`Cleared ${res.purged} stored audio file(s). Transcripts & call logs kept.`);
    } finally {
      setPurgingAudio(false);
    }
  }

  async function handleDownloadServerCsv() {
    setExportMsg(null);
    setDownloadingServerCsv(true);
    try {
      const resp = await fetch(getBackendCsvExportUrl());
      if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dateTag = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `ascii-leaddesk-leads-${dateTag}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setExportMsg("Server CSV downloaded.");
    } catch {
      downloadLeadsCsvClient(leads);
      setExportMsg("Server unreachable; downloaded instant offline CSV instead.");
    } finally {
      setDownloadingServerCsv(false);
    }
  }

  async function handleToggleNotifications() {
    setNotifMsg(null);
    if (!supported) {
      setNotifMsg("Browser notifications are not supported on this device/browser.");
      return;
    }

    if (notificationsEnabled) {
      setNotificationsEnabledPref(false);
      onNotificationsChange(false);
      setNotifMsg("Follow-up notifications paused.");
      return;
    }

    if (Notification.permission === "granted") {
      setNotificationsEnabledPref(true);
      onNotificationsChange(true);
      setNotifMsg("Follow-up notifications enabled.");
      return;
    }

    const res = await requestNotificationPermission();
    if (res === "granted") {
      onNotificationsChange(true);
      setNotifMsg("Permission granted! Reminders are now active while the app is open.");
    } else {
      onNotificationsChange(false);
      setNotifMsg("Permission blocked by browser. Enable notifications in site settings.");
    }
  }

  const storedMb = recStats ? (recStats.total_bytes / (1024 * 1024)).toFixed(2) : "0.00";

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          App Install, Ignore List, Export & Sync
        </h2>
        <p className="text-xs text-slate-500">
          Install the Android APK, manage personal/team Ignore List, export CSV, and configure reminders.
        </p>
      </div>

      {/* Android Native Auto-Call Watcher Card (Shown when running inside APK) */}
      {isAndroid && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Android Call Recording Sync (Oppo / Samsung / OnePlus)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Automatically detects non-ignored calls and asks before sending recordings to AI.
              </p>
            </div>
            <Smartphone className="h-5 w-5 shrink-0 text-emerald-600" />
          </div>

          {nativeStatus && (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                Phone & Call Log:{" "}
                <strong
                  className={
                    nativeStatus.hasPhoneStatePermission && nativeStatus.hasCallLogPermission
                      ? "text-emerald-700"
                      : "text-amber-700"
                  }
                >
                  {nativeStatus.hasPhoneStatePermission && nativeStatus.hasCallLogPermission
                    ? "Granted"
                    : "Needed"}
                </strong>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                All Files / Audio:{" "}
                <strong
                  className={nativeStatus.hasAllFilesAccess ? "text-emerald-700" : "text-amber-700"}
                >
                  {nativeStatus.hasAllFilesAccess ? "Granted" : "Needed"}
                </strong>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                await requestNativePermissions();
                await refreshNative();
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              <span>Grant Call & Contacts Permissions</span>
            </button>
            <button
              type="button"
              onClick={() => openNativeAllFilesSettings()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Allow Recording Folder Access</span>
            </button>
            <button
              type="button"
              disabled={importingContacts}
              onClick={handleImportContacts}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
            >
              <Users className="h-3.5 w-3.5" />
              <span>
                {importingContacts ? "Importing..." : "Import Saved Contacts to Ignore List"}
              </span>
            </button>
          </div>

          <div className="space-y-1.5 pt-1">
            <label className="block text-xs font-medium text-slate-700">
              Recording Folder Path (auto-detected:{" "}
              {nativeStatus?.detectedSampleFiles ?? 0} files)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={customFolder}
                onChange={(e) => setCustomFolder(e.target.value)}
                placeholder="/storage/emulated/0/Recordings/Call"
                className="h-10 flex-1 rounded-lg border border-slate-300 px-3 text-xs focus:border-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSaveFolder}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Save Path
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Install Android App (APK) Section (Shown in Web Browser) */}
      {!isAndroid && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Install Android App (APK) — Call Recording & AI Sync
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Install once on Oppo F15, Samsung, or OnePlus. The APK loads this live web UI directly so UI updates appear automatically without reinstalling new APK versions.
              </p>
            </div>
            <Smartphone className="h-5 w-5 shrink-0 text-slate-500" />
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <a
              href={APK_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4" />
              <span>Download Android APK</span>
            </a>
            <a
              href={RELEASES_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <span>GitHub Releases</span>
            </a>
          </div>
          <p className="text-[11px] text-slate-500">
            First launch inside the APK imports your saved personal/team contacts into the Ignore List and watches Samsung / Oppo / OnePlus system call recordings with a confirmation notification.
          </p>
        </section>
      )}

      {/* Ignore List Manager (Personal & Team Numbers) */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Ignore List — Personal & Team Numbers ({ignoreList.length})
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Calls from these numbers are silently skipped (no notification, never sent to AI). Remove any number anytime if a client was added by mistake.
            </p>
          </div>
          <ShieldAlert className="h-5 w-5 shrink-0 text-slate-400" />
        </div>

        <form onSubmit={handleAddIgnore} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <input
            type="tel"
            value={newIgnorePhone}
            onChange={(e) => setNewIgnorePhone(e.target.value)}
            placeholder="Phone number (+91...)"
            className="h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums sm:col-span-5 focus:border-slate-900 focus:outline-none"
          />
          <input
            type="text"
            value={newIgnoreLabel}
            onChange={(e) => setNewIgnoreLabel(e.target.value)}
            placeholder="Label (e.g. Team / Family)"
            className="h-10 rounded-lg border border-slate-300 px-3 text-xs sm:col-span-4 focus:border-slate-900 focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex h-10 items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-800 sm:col-span-3 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Ignore</span>
          </button>
        </form>

        {ignoreMsg && <p className="text-xs font-medium text-emerald-700">{ignoreMsg}</p>}

        {ignoreList.length > 0 && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={ignoreSearch}
                onChange={(e) => setIgnoreSearch(e.target.value)}
                placeholder="Search ignored numbers..."
                className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs focus:border-slate-400 focus:bg-white focus:outline-none"
              />
            </div>

            <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
              {filteredIgnored.slice(0, 100).map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-800">
                      {item.label || item.phone}
                    </div>
                    <div className="truncate text-[11px] text-slate-500 tabular-nums">
                      {item.phone} · {item.source}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveIgnore(item)}
                    title="Move out of Ignore List"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                  >
                    <UserMinus className="h-3 w-3" />
                    <span>Remove</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {ignoreLoading && ignoreList.length === 0 && (
          <p className="text-xs text-slate-400">Loading Ignore List...</p>
        )}
      </section>

      {/* Stored Audio Recordings (Testing Retention) */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Stored Call Recordings ({recStats?.count ?? 0} files · {storedMb} MB)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Recordings are stored temporarily during verification so you can replay them inside Lead Detail. Once satisfied, clear them here or enable AUTO_DELETE_AUDIO on Render.
            </p>
          </div>
          <HardDrive className="h-5 w-5 shrink-0 text-slate-400" />
        </div>
        {(recStats?.count ?? 0) > 0 && (
          <button
            type="button"
            disabled={purgingAudio}
            onClick={handlePurgeRecordings}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{purgingAudio ? "Clearing Audio..." : "Delete All Stored Audio Files"}</span>
          </button>
        )}
      </section>

      {/* CSV Export Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Export Leads to CSV</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Includes Business Name, Contact, Phone, WhatsApp, Status, Summary, Follow-Up Date, and Call History count ({leads.length} total leads).
            </p>
          </div>
          <Download className="h-5 w-5 shrink-0 text-slate-400" />
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            disabled={downloadingServerCsv}
            onClick={handleDownloadServerCsv}
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>{downloadingServerCsv ? "Downloading..." : "Download Server CSV"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              downloadLeadsCsvClient(leads);
              setExportMsg("Offline CSV downloaded.");
            }}
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>Instant Offline CSV</span>
          </button>
        </div>
        {exportMsg && <p className="text-xs text-slate-600">{exportMsg}</p>}
      </section>

      {/* Browser Notification Reminders */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Follow-Up Browser Reminders</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Receive desktop or mobile alerts for due & overdue callbacks while LeadDesk is open or installed.
            </p>
          </div>
          {notificationsEnabled ? (
            <Bell className="h-5 w-5 shrink-0 text-emerald-600" />
          ) : (
            <BellOff className="h-5 w-5 shrink-0 text-slate-400" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleNotifications}
            className={`inline-flex h-11 items-center gap-2 rounded-lg px-4 text-sm font-medium transition cursor-pointer ${
              notificationsEnabled
                ? "border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                : "bg-slate-900 text-white hover:bg-slate-800"
            }`}
          >
            {notificationsEnabled ? (
              <>
                <CheckCircle2 className="h-4 w-4" />
                <span>Reminders Enabled (Tap to Pause)</span>
              </>
            ) : (
              <>
                <Bell className="h-4 w-4" />
                <span>Enable Follow-Up Notifications</span>
              </>
            )}
          </button>

          {permission === "granted" && (
            <button
              type="button"
              onClick={sendTestNotification}
              className="inline-flex h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Send Test Alert
            </button>
          )}
        </div>

        {notifMsg && <p className="text-xs text-slate-600">{notifMsg}</p>}
      </section>

      {/* Offline & Sync Status */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Sync & Offline Fallback</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {isOfflineCache
                ? "Currently showing cached leads from LocalStorage."
                : "Connected to backend API & TiDB Cloud database."}
              {" "}
              {pendingSyncCount > 0
                ? `${pendingSyncCount} offline change(s) waiting to sync.`
                : "All local changes are synced."}
            </p>
          </div>
          {isOfflineCache ? (
            <WifiOff className="h-5 w-5 shrink-0 text-amber-600" />
          ) : (
            <RefreshCw className="h-5 w-5 shrink-0 text-slate-400" />
          )}
        </div>

        <button
          type="button"
          disabled={isSyncing}
          onClick={() => onSyncNow()}
          className="inline-flex h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`h-4 w-4 ${isSyncing ? "animate-spin" : ""}`} />
          <span>{isSyncing ? "Syncing..." : "Refresh & Sync Now"}</span>
        </button>
      </section>

      {/* PWA Install prompt card */}
      {canInstallPwa && (
        <section className="rounded-xl border border-slate-200 bg-slate-900 p-4 sm:p-5 text-white flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold">Install ASCII LeadDesk PWA</h3>
            <p className="mt-0.5 text-xs text-slate-300">
              Add to your home screen for quick browser access.
            </p>
          </div>
          <button
            type="button"
            onClick={onInstallPwa}
            className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-900 hover:bg-slate-100 cursor-pointer"
          >
            <Smartphone className="h-4 w-4" />
            <span>Install</span>
          </button>
        </section>
      )}
    </div>
  );
}
