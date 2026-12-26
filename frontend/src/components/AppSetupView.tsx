import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileAudio,
  FolderOpen,
  HardDrive,
  Plus,
  Search,
  ShieldAlert,
  Smartphone,
  Trash2,
  UserMinus,
  Users,
} from "lucide-react";
import {
  addIgnoredNumber,
  API_BASE_URL,
  bulkImportIgnoredNumbers,
  fetchIgnoreList,
  fetchLatestAppVersion,
  fetchRecordingStats,
  LatestAppVersionInfo,
  mergeNativeIgnoreList,
  purgeAllRecordings,
  removeIgnoredNumber,
} from "../api/client";
import {
  diagnoseNativeLastCall,
  getAndroidIgnoreList,
  getNativeAppVersion,
  getNativeWatcherStatus,
  importAndroidContacts,
  isAndroidNativeApp,
  NativeCallWatcherStatus,
  openNativeAllFilesSettings,
  requestNativePermissions,
  sendNativeTestNotification,
  setNativeBackendUrl,
  setNativeRecordingFolder,
  syncIgnoreListToAndroid,
} from "../native/callWatcher";
import { IgnoredNumber, RecordingStats } from "../types";

const APK_DOWNLOAD_URL =
  "https://github.com/akashraval3709-prog/ascii-leaddesk/releases/download/latest/ascii-leaddesk.apk";
const RELEASES_PAGE_URL =
  "https://github.com/akashraval3709-prog/ascii-leaddesk/releases";

interface AppSetupViewProps {
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onRefreshLeads: () => Promise<void>;
  onOpenRecordingPicker: () => void;
  onOpenApkUpdateModal: (info: LatestAppVersionInfo) => void;
}

export function AppSetupView({
  canInstallPwa,
  onInstallPwa,
  onRefreshLeads,
  onOpenRecordingPicker,
  onOpenApkUpdateModal,
}: AppSetupViewProps) {
  const [ignoreList, setIgnoreList] = useState<IgnoredNumber[]>([]);
  const [ignoreLoading, setIgnoreLoading] = useState(false);
  const [ignoreSearch, setIgnoreSearch] = useState("");
  const [newIgnorePhone, setNewIgnorePhone] = useState("");
  const [newIgnoreLabel, setNewIgnoreLabel] = useState("");
  const [ignoreMsg, setIgnoreMsg] = useState<string | null>(null);

  const [recStats, setRecStats] = useState<RecordingStats | null>(null);
  const [purgingAudio, setPurgingAudio] = useState(false);
  const [audioMsg, setAudioMsg] = useState<string | null>(null);

  const isAndroid = isAndroidNativeApp();
  const [nativeStatus, setNativeStatus] = useState<NativeCallWatcherStatus | null>(null);
  const [customFolder, setCustomFolder] = useState("");
  const [importingContacts, setImportingContacts] = useState(false);
  const [diagText, setDiagText] = useState<string | null>(null);
  const [localVersion, setLocalVersion] = useState<{ versionCode: number; versionName: string } | null>(null);
  const [updatingApk, setUpdatingApk] = useState(false);
  const [demoPercent, setDemoPercent] = useState<number | null>(null);

  useEffect(() => {
    loadIgnoreAndStats();
    if (!isAndroid) return;
    refreshNative();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refreshNative();
      }
    };
    const onFocus = () => refreshNative();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [isAndroid]);

  async function loadIgnoreAndStats() {
    setIgnoreLoading(true);
    try {
      let list = await fetchIgnoreList();
      if (isAndroid) {
        const nativeRows = await getAndroidIgnoreList();
        if (nativeRows.length > 0) {
          list = await mergeNativeIgnoreList(nativeRows);
        }
      }
      setIgnoreList(list);
      await syncIgnoreListToAndroid(list);
      const stats = await fetchRecordingStats();
      setRecStats(stats);
    } catch {
      // ignore offline
    } finally {
      setIgnoreLoading(false);
    }
  }

  async function refreshNative() {
    await setNativeBackendUrl(API_BASE_URL);
    const [st, ver] = await Promise.all([getNativeWatcherStatus(), getNativeAppVersion()]);
    if (ver) setLocalVersion(ver);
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
      const permStatus = await requestNativePermissions();
      if (permStatus) setNativeStatus(permStatus);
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
      setIgnoreMsg(`Recording folder updated (${res.fileCount} audio files detected).`);
      await refreshNative();
    }
  }

  async function handlePurgeRecordings() {
    setPurgingAudio(true);
    setAudioMsg(null);
    try {
      const res = await purgeAllRecordings();
      setRecStats({ count: 0, total_bytes: 0 });
      await onRefreshLeads();
      setAudioMsg(`Cleared ${res.purged} stored audio file(s). Transcripts & call logs kept.`);
    } finally {
      setPurgingAudio(false);
    }
  }

  const storedMb = recStats ? (recStats.total_bytes / (1024 * 1024)).toFixed(2) : "0.00";

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          {isAndroid ? "Android Call Sync & Ignore List" : "Install ASCII LeadDesk App"}
        </h2>
        <p className="text-xs text-slate-500">
          {isAndroid
            ? "Manage call-recording permissions, recording folder, and ignored personal/team numbers."
            : "Install the Android APK on Oppo F15, Samsung, or OnePlus for automatic call recording sync with AI."}
        </p>
      </div>

      {/* Web-only: Dedicated APK Install Section */}
      {!isAndroid && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                <span>APK Ready · Auto-Syncs Live Web UI</span>
              </div>
              <h3 className="text-base sm:text-lg font-semibold tracking-tight text-slate-900">
                Download ASCII LeadDesk Android App
              </h3>
            </div>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs">
              <Smartphone className="h-5 w-5" />
            </div>
          </div>

          <p className="text-xs sm:text-sm leading-relaxed text-slate-600">
            Install once on Oppo F15, Samsung, or OnePlus. The APK loads this live web interface directly from{" "}
            <span className="font-medium text-slate-900">ascii-leaddesk.pages.dev</span>, so UI updates arrive automatically without reinstalling.
          </p>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <a
              href={APK_DOWNLOAD_URL}
              download="ascii-leaddesk.apk"
              className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-slate-800 active:scale-[0.99] sm:col-span-2"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>Download Android APK (4.9 MB)</span>
            </a>
            <a
              href={RELEASES_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-12 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs sm:text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <span>All Releases</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            </a>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 sm:p-4 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              Setup Steps (Oppo F15 / Samsung / OnePlus)
            </div>
            <ul className="space-y-2 text-xs text-slate-600 leading-relaxed">
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                  1
                </span>
                <span>
                  Tap <strong>Download Android APK</strong> above and allow &ldquo;Install unknown apps&rdquo; if Android asks.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                  2
                </span>
                <span>
                  Open the installed app → go to <strong>App Sync</strong> tab → grant Phone, Call Log, Contacts &amp; All Files access.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                  3
                </span>
                <span>
                  Tap <strong>Import Saved Contacts to Ignore List</strong> once so personal &amp; team calls are skipped silently.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                  4
                </span>
                <span>
                  Keep your phone&apos;s default Dialer Auto Call Recording ON — non-ignored calls prompt you with{" "}
                  <strong>[ Save with AI ]</strong> right after hanging up.
                </span>
              </li>
            </ul>
          </div>
        </section>
      )}

      {/* PWA Browser Install Card (when browser supports install prompt) */}
      {!isAndroid && canInstallPwa && (
        <section className="rounded-xl border border-slate-200 bg-slate-900 p-4 sm:p-5 text-white flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold">Or Add Web PWA to Home Screen</h3>
            <p className="mt-0.5 text-xs text-slate-300">
              Lightweight browser shortcut (use APK above for automatic call-recording detection).
            </p>
          </div>
          <button
            type="button"
            onClick={onInstallPwa}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-900 hover:bg-slate-100 cursor-pointer"
          >
            <Smartphone className="h-4 w-4" />
            <span>Add PWA</span>
          </button>
        </section>
      )}

      {/* Native Android Controls (Shown inside APK) */}
      {isAndroid && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="mb-1 inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                <span>Live Web UI · Auto-Synced</span>
              </div>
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
                Phone &amp; Call Log:{" "}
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
                const st = await requestNativePermissions();
                if (st) setNativeStatus(st);
                await refreshNative();
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              <span>Grant Call &amp; Contacts Permissions</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                await openNativeAllFilesSettings();
                await refreshNative();
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>Allow Recording Folder Access</span>
            </button>
            <button
              type="button"
              disabled={importingContacts}
              onClick={handleImportContacts}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
            >
              <Users className="h-3.5 w-3.5" />
              <span>
                {importingContacts ? "Importing..." : "Import Saved Contacts to Ignore List"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => refreshNative()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <span>Refresh Status</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                await sendNativeTestNotification();
                const d = await diagnoseNativeLastCall();
                if (d) {
                  setDiagText(
                    d.error
                      ? `Error: ${d.error} | Audio files: ${d.detectedAudioCount ?? 0}`
                      : `Last call: ${d.number} (${d.durationSeconds}s) | Ignored: ${
                          d.ignored ? "YES" : "NO"
                        } | Recording: ${d.matchedRecording || "None found"} | Total audio: ${
                          d.detectedAudioCount ?? 0
                        }`
                  );
                }
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <span>Test Alert &amp; Check Last Call</span>
            </button>
            <button
              type="button"
              onClick={onOpenRecordingPicker}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 cursor-pointer"
            >
              <FileAudio className="h-3.5 w-3.5" />
              <span>Process Missed / Failed Recording</span>
            </button>
            <button
              type="button"
              disabled={updatingApk}
              onClick={async () => {
                setUpdatingApk(true);
                setDiagText(null);
                try {
                  const [latest, freshVer] = await Promise.all([
                    fetchLatestAppVersion(),
                    getNativeAppVersion(),
                  ]);
                  if (freshVer) setLocalVersion(freshVer);
                  const curCode = freshVer?.versionCode ?? localVersion?.versionCode ?? 1;
                  if (latest.versionCode <= curCode) {
                    setDiagText(
                      `You are already on the latest APK (v${freshVer?.versionName ?? localVersion?.versionName ?? "1.0"}). UI updates load automatically from web.`
                    );
                  } else {
                    onOpenApkUpdateModal(latest);
                  }
                } catch (err) {
                  setDiagText(err instanceof Error ? err.message : "Update check failed.");
                } finally {
                  setUpdatingApk(false);
                }
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <span>
                {updatingApk
                  ? "Checking Update..."
                  : `Check APK Update (v${localVersion?.versionName ?? "1.0"})`}
              </span>
            </button>
            <button
              type="button"
              disabled={demoPercent !== null}
              onClick={() => {
                setDemoPercent(2);
                let pct = 2;
                const timer = window.setInterval(() => {
                  pct += 14;
                  if (pct >= 100) {
                    setDemoPercent(100);
                    window.clearInterval(timer);
                    window.setTimeout(() => setDemoPercent(null), 1500);
                  } else {
                    setDemoPercent(pct);
                  }
                }, 180);
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 cursor-pointer"
            >
              <span>{demoPercent !== null ? `Testing ${demoPercent}%...` : "Test Green % Bar"}</span>
            </button>
          </div>

          {demoPercent !== null && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-emerald-900">
                  {demoPercent >= 100 ? "Install Ready (UI Test)" : "Downloading update..."}
                </span>
                <span className="text-emerald-700 tabular-nums">{demoPercent}%</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-emerald-100">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-150 ease-out"
                  style={{ width: `${demoPercent}%` }}
                />
              </div>
            </div>
          )}

          {diagText && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-700 break-all">
              {diagText}
            </div>
          )}

          <div className="space-y-1.5 pt-1">
            <label className="block text-xs font-medium text-slate-700">
              Recording Folder Path (detected: {nativeStatus?.detectedSampleFiles ?? 0} files)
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

      {/* Ignore List Manager (Personal & Team Numbers) */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              This Phone&apos;s Ignore List — Personal &amp; Team ({ignoreList.length})
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Stored privately on this device only (never shared with team phones). Calls from these numbers are silently skipped.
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
        {audioMsg && <p className="text-xs text-emerald-700">{audioMsg}</p>}
      </section>
    </div>
  );
}
