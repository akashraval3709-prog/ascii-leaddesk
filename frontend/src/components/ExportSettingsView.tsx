import { useState } from "react";
import {
  Bell,
  BellOff,
  CheckCircle2,
  Download,
  RefreshCw,
  Smartphone,
  WifiOff,
} from "lucide-react";
import { getBackendCsvExportUrl } from "../api/client";
import { Lead } from "../types";
import { downloadLeadsCsvClient } from "../utils/csv";
import {
  isNotificationsSupported,
  requestNotificationPermission,
  sendTestNotification,
  setNotificationsEnabledPref,
} from "../utils/notifications";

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
}: ExportSettingsViewProps) {
  const [notifMsg, setNotifMsg] = useState<string | null>(null);
  const [downloadingServerCsv, setDownloadingServerCsv] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const supported = isNotificationsSupported();
  const permission = supported ? Notification.permission : "denied";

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

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h2 className="text-base font-semibold text-slate-900">Export, Reminders & Sync</h2>
        <p className="text-xs text-slate-500">
          Backup your ASCII WEB STUDIO outreach data, manage alerts, and sync offline edits.
        </p>
      </div>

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
            <h3 className="text-sm font-semibold">Install ASCII LeadDesk App</h3>
            <p className="mt-0.5 text-xs text-slate-300">
              Add to your Android/iOS or Desktop home screen for instant 1-tap access.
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
