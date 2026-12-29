import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  CalendarClock,
  CheckCircle2,
  Clock,
  Inbox,
  Plus,
} from "lucide-react";
import {
  API_BASE_URL,
  AuthUser,
  bulkImportIgnoredNumbers,
  clearAuthSession,
  createLead,
  deleteLead,
  fetchIgnoreList,
  fetchLatestAppVersion,
  fetchLeads,
  getAuthToken,
  getPendingCount,
  getStoredAuthUser,
  LatestAppVersionInfo,
  loadCachedLeads,
  logLeadCall,
  mergeNativeIgnoreList,
  setOnUnauthorizedHandler,
  syncPendingMutations,
  updateLead,
} from "./api/client";
import { AIVoiceModal } from "./components/AIVoiceModal";
import { AppSetupView } from "./components/AppSetupView";
import { AuthScreen } from "./components/AuthScreen";
import { BottomNav } from "./components/BottomNav";
import { CallLogModal } from "./components/CallLogModal";
import { ExportSettingsView } from "./components/ExportSettingsView";
import { LeadCard } from "./components/LeadCard";
import { LeadDetail } from "./components/LeadDetail";
import { LeadDrawer } from "./components/LeadDrawer";
import { PipelineView } from "./components/PipelineView";
import { StatusFilterValue, StatusPills } from "./components/StatusPills";
import { TopBar } from "./components/TopBar";
import {
  consumePendingVoicePrompt,
  getAndroidIgnoreList,
  getNativeAppVersion,
  getNativeWatcherStatus,
  importAndroidContacts,
  installNativeApkUpdate,
  isAndroidNativeApp,
  onApkDownloadProgress,
  setNativeBackendUrl,
  syncAuthTokenToAndroid,
  syncClientsToAndroid,
  syncIgnoreListToAndroid,
} from "./native/callWatcher";
import { CallLogPayload, Lead, LeadPayload, NavTab } from "./types";
import { classifyFollowUp } from "./utils/dates";
import { checkAndNotifyDueLeads, getNotificationsEnabled } from "./utils/notifications";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export default function App() {
  const [authToken, setAuthToken] = useState<string | null>(() => getAuthToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => getStoredAuthUser());
  const [leads, setLeads] = useState<Lead[]>(() => loadCachedLeads());
  const [loading, setLoading] = useState(() => loadCachedLeads().length === 0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isOfflineCache, setIsOfflineCache] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(getPendingCount());
  const [isSyncing, setIsSyncing] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>("today");
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("All");
  const [search, setSearch] = useState("");

  const [selectedLeadId, setSelectedLeadId] = useState<number | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [callModalLead, setCallModalLead] = useState<Lead | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiTargetLead, setAiTargetLead] = useState<Lead | null>(null);
  const [aiInitialPhone, setAiInitialPhone] = useState<string | null>(null);
  const [aiInitialMode, setAiInitialMode] = useState<"voice_note" | "recording">("voice_note");
  const [aiInitialFilePath, setAiInitialFilePath] = useState<string | null>(null);

  const [notificationsEnabled, setNotificationsEnabled] = useState(getNotificationsEnabled());
  const [toast, setToast] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [availableApkUpdate, setAvailableApkUpdate] = useState<LatestAppVersionInfo | null>(null);
  const [apkUpdateStatus, setApkUpdateStatus] = useState<string | null>(null);
  const [apkSignatureMismatch, setApkSignatureMismatch] = useState(false);
  const [apkUpdating, setApkUpdating] = useState(false);
  const [apkProgress, setApkProgress] = useState<{
    percent: number;
    phase: "downloading" | "installing";
    sizeLabel?: string;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const refreshLeads = useCallback(async (syncFirst = false) => {
    if (!authToken) return;
    setLoadError(null);
    try {
      if (syncFirst && getPendingCount() > 0) {
        setIsSyncing(true);
        const syncRes = await syncPendingMutations();
        setPendingSyncCount(syncRes.remaining);
        if (syncRes.synced > 0) {
          showToast(`Synced ${syncRes.synced} offline change(s).`);
        }
      }
      const { leads: fetched, fromCache } = await fetchLeads();
      setLeads(fetched);
      setIsOfflineCache(fromCache);
      setPendingSyncCount(getPendingCount());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load leads.");
    } finally {
      setIsSyncing(false);
      setLoading(false);
    }
  }, [authToken, showToast]);

  const handleLogout = useCallback(() => {
    clearAuthSession();
    setAuthToken(null);
    setCurrentUser(null);
    setMobileDetailOpen(false);
    if (isAndroidNativeApp()) {
      syncAuthTokenToAndroid("");
    }
  }, []);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      handleLogout();
      showToast("Session expired. Please log in again.");
    });
    return () => setOnUnauthorizedHandler(null);
  }, [handleLogout, showToast]);

  useEffect(() => {
    if (authToken && isAndroidNativeApp()) {
      syncAuthTokenToAndroid(authToken);
    }
  }, [authToken]);

  useEffect(() => {
    if (!authToken) return;
    refreshLeads(true);
  }, [authToken, refreshLeads]);

  // Auto-sync when browser regains connectivity
  useEffect(() => {
    const handleOnline = () => {
      refreshLeads(true);
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [refreshLeads]);

  // Sync leads & ignore list to native Android Capacitor CallWatcher
  useEffect(() => {
    if (!isAndroidNativeApp()) return;
    syncClientsToAndroid(leads);
  }, [leads]);

  useEffect(() => {
    if (!isAndroidNativeApp()) return;
    let active = true;

    const checkApkUpdate = async () => {
      try {
        const [localVer, latestVer] = await Promise.all([
          getNativeAppVersion(),
          fetchLatestAppVersion(),
        ]);
        if (!active || !localVer || !latestVer) return;
        if (latestVer.versionCode > localVer.versionCode) {
          setAvailableApkUpdate(latestVer);
        } else {
          setAvailableApkUpdate(null);
          setApkProgress(null);
          setApkUpdateStatus(null);
        }
      } catch {
        // Ignore update check failure when offline
      }
    };

    const onVis = () => {
      if (document.visibilityState === "visible") {
        checkApkUpdate();
      }
    };
    document.addEventListener("visibilitychange", onVis);

    (async () => {
      await setNativeBackendUrl(API_BASE_URL);
      const st = await getNativeWatcherStatus();
      if (st && st.hasContactsPermission && !st.contactsAutoImported) {
        const contacts = await importAndroidContacts();
        if (contacts.length > 0) {
          await bulkImportIgnoredNumbers(
            contacts.map((c) => ({ phone: c.phone, label: c.label, source: "contacts_import" }))
          );
        }
      }
      try {
        const nativeRows = await getAndroidIgnoreList();
        const list =
          nativeRows.length > 0 ? await mergeNativeIgnoreList(nativeRows) : await fetchIgnoreList();
        await syncIgnoreListToAndroid(list);
      } catch {
        // ignore offline
      }
      const pendingVoice = await consumePendingVoicePrompt();
      if (active && pendingVoice && (pendingVoice.phone || pendingVoice.leadId || pendingVoice.filePath)) {
        const found = pendingVoice.leadId
          ? leads.find((l) => l.id === pendingVoice.leadId) || null
          : null;
        setAiTargetLead(found);
        setAiInitialPhone(pendingVoice.phone || null);
        setAiInitialMode(pendingVoice.filePath ? "recording" : "voice_note");
        setAiInitialFilePath(pendingVoice.filePath || null);
        setAiModalOpen(true);
      }

      await checkApkUpdate();
    })();

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // PWA install prompt listener
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  // Periodic follow-up notification checker
  useEffect(() => {
    if (!notificationsEnabled || leads.length === 0) return;
    checkAndNotifyDueLeads(leads);
    const interval = window.setInterval(() => {
      checkAndNotifyDueLeads(leads);
    }, 60_000);
    return () => window.clearInterval(interval);
  }, [notificationsEnabled, leads]);

  // Instant client-side search & status filtering
  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((lead) => {
      if (statusFilter !== "All" && lead.status !== statusFilter) return false;
      if (!q) return true;
      return (
        lead.business_name.toLowerCase().includes(q) ||
        (lead.contact_person || "").toLowerCase().includes(q) ||
        lead.phone.toLowerCase().includes(q) ||
        (lead.whatsapp_number || "").toLowerCase().includes(q) ||
        (lead.summary || "").toLowerCase().includes(q)
      );
    });
  }, [leads, statusFilter, search]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {
      All: leads.length,
      New: 0,
      Interested: 0,
      "Follow-Up": 0,
      Converted: 0,
      "Not Interested": 0,
    };
    for (const l of leads) {
      counts[l.status] = (counts[l.status] || 0) + 1;
    }
    return counts;
  }, [leads]);

  const { overdueLeads, dueTodayLeads, upcomingLeads, activeUnscheduledLeads } = useMemo(() => {
    const now = new Date();
    const overdue: Lead[] = [];
    const today: Lead[] = [];
    const upcoming: Lead[] = [];
    const unscheduled: Lead[] = [];

    for (const lead of filteredLeads) {
      if (lead.status === "Not Interested") continue;
      const bucket = classifyFollowUp(lead, now);
      if (bucket === "overdue") overdue.push(lead);
      else if (bucket === "today") today.push(lead);
      else if (bucket === "upcoming") upcoming.push(lead);
      else if (lead.status !== "Converted") unscheduled.push(lead);
    }

    const byFollowUpAsc = (a: Lead, b: Lead) =>
      new Date(a.next_follow_up_at || 0).getTime() - new Date(b.next_follow_up_at || 0).getTime();

    overdue.sort(byFollowUpAsc);
    today.sort(byFollowUpAsc);
    upcoming.sort(byFollowUpAsc);

    return {
      overdueLeads: overdue,
      dueTodayLeads: today,
      upcomingLeads: upcoming,
      activeUnscheduledLeads: unscheduled,
    };
  }, [filteredLeads]);

  const priorityDueLeads = useMemo(
    () => [...overdueLeads, ...dueTodayLeads],
    [overdueLeads, dueTodayLeads]
  );

  const globalDueCount = useMemo(() => {
    const now = new Date();
    return leads.filter((l) => {
      const b = classifyFollowUp(l, now);
      return b === "overdue" || b === "today";
    }).length;
  }, [leads]);

  const archiveLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (l.status !== "Not Interested") return false;
      if (!q) return true;
      return (
        l.business_name.toLowerCase().includes(q) ||
        (l.contact_person || "").toLowerCase().includes(q) ||
        l.phone.toLowerCase().includes(q) ||
        (l.summary || "").toLowerCase().includes(q)
      );
    });
  }, [leads, search]);

  const allLeadsExcludingArchiveUnlessFiltered = useMemo(() => {
    if (statusFilter === "Not Interested") return filteredLeads;
    if (statusFilter === "All") {
      return filteredLeads.filter((l) => l.status !== "Not Interested");
    }
    return filteredLeads;
  }, [filteredLeads, statusFilter]);

  const selectedLead = useMemo(
    () => leads.find((l) => l.id === selectedLeadId) || null,
    [leads, selectedLeadId]
  );

  // Auto-select first visible lead on desktop when none selected
  useEffect(() => {
    if (selectedLeadId && leads.some((l) => l.id === selectedLeadId)) return;
    if (priorityDueLeads.length > 0) {
      setSelectedLeadId(priorityDueLeads[0].id);
    } else if (upcomingLeads.length > 0) {
      setSelectedLeadId(upcomingLeads[0].id);
    } else if (leads.length > 0) {
      setSelectedLeadId(leads[0].id);
    } else {
      setSelectedLeadId(null);
    }
  }, [leads, selectedLeadId, priorityDueLeads, upcomingLeads]);

  function handleSelectLead(lead: Lead) {
    setSelectedLeadId(lead.id);
    setMobileDetailOpen(true);
  }

  function handleOpenAddDrawer() {
    setEditingLead(null);
    setDrawerOpen(true);
  }

  function handleOpenEditDrawer(lead: Lead) {
    setEditingLead(lead);
    setDrawerOpen(true);
  }

  async function handleSaveLead(payload: LeadPayload, editingLeadId?: number) {
    if (editingLeadId !== undefined) {
      const { lead, queuedOffline } = await updateLead(editingLeadId, payload);
      setLeads((prev) => prev.map((l) => (l.id === editingLeadId ? lead : l)));
      setSelectedLeadId(lead.id);
      setPendingSyncCount(getPendingCount());
      setIsOfflineCache(queuedOffline);
      showToast(queuedOffline ? "Updated offline (will sync)." : "Lead updated.");
    } else {
      const { lead, queuedOffline } = await createLead(payload);
      setLeads((prev) => [lead, ...prev]);
      setSelectedLeadId(lead.id);
      setPendingSyncCount(getPendingCount());
      setIsOfflineCache(queuedOffline);
      showToast(
        queuedOffline
          ? "Saved offline (will sync)."
          : lead.duplicate_warning || "Lead added."
      );
    }
  }

  async function handleLogCallSubmit(leadId: number, payload: CallLogPayload) {
    const { lead, queuedOffline } = await logLeadCall(leadId, payload);
    setLeads((prev) => prev.map((l) => (l.id === leadId ? lead : l)));
    setSelectedLeadId(lead.id);
    setPendingSyncCount(getPendingCount());
    setIsOfflineCache(queuedOffline);
    showToast(queuedOffline ? "Call logged offline (will sync)." : "Call logged.");
  }

  async function handleSaveAiExtracted(params: {
    matchedLeadId?: number | null;
    leadPayload: LeadPayload;
    callPayload: CallLogPayload;
  }) {
    const normDigits = (raw?: string | null) => {
      const d = (raw || "").replace(/\D/g, "");
      return d.length > 10 ? d.slice(-10) : d;
    };

    let targetId = params.matchedLeadId || null;
    if (!targetId) {
      const targetPhone = normDigits(params.leadPayload.phone);
      if (targetPhone.length >= 7) {
        const existing = leads.find((l) => normDigits(l.phone) === targetPhone);
        if (existing) {
          targetId = existing.id;
        }
      }
    }

    if (targetId) {
      const { lead } = await logLeadCall(targetId, params.callPayload);
      setLeads((prev) => prev.map((l) => (l.id === targetId ? lead : l)));
      setSelectedLeadId(lead.id);
      showToast("Call log added to existing lead.");
    } else {
      const { lead: created } = await createLead({
        ...params.leadPayload,
        allow_duplicate: false,
      });
      const { lead: withCall } = await logLeadCall(created.id, params.callPayload);
      setLeads((prev) => [withCall, ...prev.filter((l) => l.id !== withCall.id)]);
      setSelectedLeadId(withCall.id);
      showToast("New lead created from AI audio.");
    }
  }

  async function handleQuickReschedule(lead: Lead, nextIso: string) {
    const nextStatus =
      lead.status === "New" || lead.status === "Not Interested" ? "Follow-Up" : lead.status;
    const { lead: updated, queuedOffline } = await updateLead(lead.id, {
      next_follow_up_at: nextIso,
      status: nextStatus,
    });
    setLeads((prev) => prev.map((l) => (l.id === lead.id ? updated : l)));
    setPendingSyncCount(getPendingCount());
    showToast(queuedOffline ? "Rescheduled offline." : "Follow-up rescheduled.");
  }

  async function handleDeleteLead(lead: Lead) {
    const { queuedOffline } = await deleteLead(lead.id);
    setLeads((prev) => prev.filter((l) => l.id !== lead.id));
    if (selectedLeadId === lead.id) {
      setSelectedLeadId(null);
      setMobileDetailOpen(false);
    }
    setPendingSyncCount(getPendingCount());
    showToast(queuedOffline ? "Deleted offline." : "Lead deleted.");
  }

  async function handleInstallPwa() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "accepted") {
      setInstallPrompt(null);
    }
  }

  const showMasterDetail =
    activeTab === "today" || activeTab === "all" || activeTab === "archive";

  if (!authToken) {
    return (
      <AuthScreen
        onAuthenticated={(user, token) => {
          setCurrentUser(user);
          setAuthToken(token);
          if (isAndroidNativeApp()) {
            syncAuthTokenToAndroid(token);
          }
          showToast(`Welcome, ${user.name}!`);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] pb-24 lg:pb-8">
      <TopBar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          setMobileDetailOpen(false);
        }}
        search={search}
        onSearchChange={setSearch}
        onAddLead={handleOpenAddDrawer}
        onOpenAiVoice={() => {
          setAiTargetLead(null);
          setAiInitialPhone(null);
          setAiInitialMode("voice_note");
          setAiInitialFilePath(null);
          setAiModalOpen(true);
        }}
        dueCount={globalDueCount}
        archiveCount={statusCounts["Not Interested"] || 0}
        isOfflineCache={isOfflineCache}
        pendingSyncCount={pendingSyncCount}
        isSyncing={isSyncing}
        onSyncNow={() => refreshLeads(true)}
        notificationsEnabled={notificationsEnabled}
        userName={currentUser?.name}
        onLogout={handleLogout}
      />

      {/* Toast notification */}
      {toast && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 lg:bottom-6">
          <div className="flex items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-lg">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            <span>{toast}</span>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-3 pt-3 sm:px-6 sm:pt-5">
        {/* Horizontal Status Filter Pills on list views */}
        {(activeTab === "today" || activeTab === "all") && (
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <StatusPills
              selected={statusFilter}
              onSelect={setStatusFilter}
              counts={statusCounts}
              hideNotInterested={activeTab === "today"}
            />

            {/* Quick archive link on mobile/tablet inside All Leads */}
            {activeTab === "all" && (
              <button
                type="button"
                onClick={() => setActiveTab("archive")}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 self-start rounded-full border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-600 hover:bg-slate-50 lg:hidden cursor-pointer"
              >
                <Archive className="h-3.5 w-3.5" />
                <span>Not Interested ({statusCounts["Not Interested"] || 0})</span>
              </button>
            )}
          </div>
        )}

        {loadError && leads.length === 0 ? (
          <div className="rounded-xl border border-red-200 bg-white p-6 text-center">
            <p className="text-sm font-medium text-red-700">{loadError}</p>
            <button
              type="button"
              onClick={() => refreshLeads(false)}
              className="mt-3 h-10 rounded-lg bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              Retry Connection
            </button>
          </div>
        ) : loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white p-4"
              />
            ))}
          </div>
        ) : activeTab === "pipeline" ? (
          <PipelineView
            leads={filteredLeads}
            onSelectLead={(lead) => {
              setSelectedLeadId(lead.id);
              setMobileDetailOpen(true);
            }}
            onQuickLogCall={(lead) => setCallModalLead(lead)}
          />
        ) : activeTab === "app" ? (
          <AppSetupView
            canInstallPwa={Boolean(installPrompt)}
            onInstallPwa={handleInstallPwa}
            onRefreshLeads={() => refreshLeads(false)}
            onOpenRecordingPicker={() => {
              setAiTargetLead(null);
              setAiInitialPhone(null);
              setAiInitialMode("recording");
              setAiInitialFilePath(null);
              setAiModalOpen(true);
            }}
            onOpenApkUpdateModal={(info) => {
              setApkUpdateStatus(null);
              setApkSignatureMismatch(false);
              setAvailableApkUpdate(info);
            }}
          />
        ) : activeTab === "export" ? (
          <ExportSettingsView
            leads={leads}
            isOfflineCache={isOfflineCache}
            pendingSyncCount={pendingSyncCount}
            isSyncing={isSyncing}
            onSyncNow={() => refreshLeads(true)}
            notificationsEnabled={notificationsEnabled}
            onNotificationsChange={setNotificationsEnabled}
          />
        ) : (
          /* Master-Detail Two-Column Layout on Desktop, Stacked List on Mobile */
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Master Column */}
            <div className="space-y-6 lg:col-span-7 xl:col-span-7">
              {activeTab === "today" && (
                <>
                  {/* Priority: Due Today / Overdue */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <CalendarClock className="h-4 w-4 text-slate-800" />
                        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-800">
                          Due Today / Overdue
                        </h2>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {overdueLeads.length > 0 && (
                          <span className="rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700 tabular-nums">
                            {overdueLeads.length} Overdue
                          </span>
                        )}
                        <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-semibold text-slate-700 tabular-nums">
                          {priorityDueLeads.length} Total
                        </span>
                      </div>
                    </div>

                    {priorityDueLeads.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center">
                        <p className="text-sm font-medium text-slate-700">
                          You are all caught up for today!
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          No overdue or today follow-ups match your filter.
                        </p>
                        <button
                          type="button"
                          onClick={handleOpenAddDrawer}
                          className="mt-3 inline-flex h-10 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Add New Lead</span>
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {priorityDueLeads.map((lead) => (
                          <LeadCard
                            key={lead.id}
                            lead={lead}
                            selected={selectedLead?.id === lead.id}
                            onSelect={handleSelectLead}
                            onQuickLogCall={setCallModalLead}
                          />
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Upcoming Follow-Ups (2-3 day & future callbacks) */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Clock className="h-4 w-4 text-slate-600" />
                        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-600">
                          Upcoming Callbacks
                        </h2>
                      </div>
                      <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-semibold text-slate-700 tabular-nums">
                        {upcomingLeads.length}
                      </span>
                    </div>

                    {upcomingLeads.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-white p-4 text-center text-xs text-slate-500">
                        No upcoming callbacks scheduled yet.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {upcomingLeads.map((lead) => (
                          <LeadCard
                            key={lead.id}
                            lead={lead}
                            selected={selectedLead?.id === lead.id}
                            onSelect={handleSelectLead}
                            onQuickLogCall={setCallModalLead}
                          />
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Unscheduled active leads (New / Interested without a reminder set) */}
                  {activeUnscheduledLeads.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Inbox className="h-4 w-4 text-slate-500" />
                          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
                            Needs Follow-Up Date
                          </h2>
                        </div>
                        <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-semibold text-slate-700 tabular-nums">
                          {activeUnscheduledLeads.length}
                        </span>
                      </div>
                      <div className="space-y-2.5">
                        {activeUnscheduledLeads.map((lead) => (
                          <LeadCard
                            key={lead.id}
                            lead={lead}
                            selected={selectedLead?.id === lead.id}
                            onSelect={handleSelectLead}
                            onQuickLogCall={setCallModalLead}
                          />
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}

              {activeTab === "all" && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-700">
                      Active Leads ({allLeadsExcludingArchiveUnlessFiltered.length})
                    </h2>
                    <span className="text-xs text-slate-500">
                      Not Interested kept in Archive
                    </span>
                  </div>

                  {allLeadsExcludingArchiveUnlessFiltered.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
                      <p className="text-sm font-medium text-slate-700">No leads found</p>
                      <p className="mt-1 text-xs text-slate-500">
                        Try clearing search/filters or add a new lead.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {allLeadsExcludingArchiveUnlessFiltered.map((lead) => (
                        <LeadCard
                          key={lead.id}
                          lead={lead}
                          selected={selectedLead?.id === lead.id}
                          onSelect={handleSelectLead}
                          onQuickLogCall={setCallModalLead}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}

              {activeTab === "archive" && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Archive className="h-4 w-4 text-slate-600" />
                      <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-700">
                        Not Interested Archive ({archiveLeads.length})
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab("all")}
                      className="text-xs font-medium text-slate-600 hover:text-slate-900 lg:hidden cursor-pointer"
                    >
                      ← Back to All Leads
                    </button>
                  </div>

                  {archiveLeads.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
                      No archived "Not Interested" leads match your search.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {archiveLeads.map((lead) => (
                        <LeadCard
                          key={lead.id}
                          lead={lead}
                          selected={selectedLead?.id === lead.id}
                          onSelect={handleSelectLead}
                          onQuickLogCall={setCallModalLead}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>

            {/* Desktop Detail Inspector Column */}
            {showMasterDetail && (
              <aside className="hidden lg:block lg:col-span-5">
                <div className="sticky top-[132px] h-[calc(100vh-156px)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
                  {selectedLead ? (
                    <LeadDetail
                      lead={selectedLead}
                      onEdit={handleOpenEditDrawer}
                      onLogCall={setCallModalLead}
                      onAiVoiceLog={(l) => {
                        setAiTargetLead(l);
                        setAiInitialPhone(l.phone);
                        setAiInitialMode("voice_note");
                        setAiInitialFilePath(null);
                        setAiModalOpen(true);
                      }}
                      onRecordingDeleted={() => refreshLeads(false)}
                      onQuickReschedule={handleQuickReschedule}
                      onDelete={handleDeleteLead}
                    />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                      <p className="text-sm font-medium text-slate-700">Select a lead to inspect</p>
                      <p className="mt-1 text-xs text-slate-500">
                        View call history, send WhatsApp templates, or log a quick callback.
                      </p>
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        )}
      </main>

      {/* Mobile / Pipeline Detail Sheet */}
      {mobileDetailOpen && selectedLead && (
        <div
          className={`fixed inset-0 z-40 bg-white ${
            activeTab === "pipeline" ? "" : "lg:hidden"
          }`}
        >
          <LeadDetail
            lead={selectedLead}
            onEdit={handleOpenEditDrawer}
            onLogCall={setCallModalLead}
            onAiVoiceLog={(l) => {
              setAiTargetLead(l);
              setAiInitialPhone(l.phone);
              setAiInitialMode("voice_note");
              setAiInitialFilePath(null);
              setAiModalOpen(true);
            }}
            onRecordingDeleted={() => refreshLeads(false)}
            onQuickReschedule={handleQuickReschedule}
            onDelete={handleDeleteLead}
            onCloseMobile={() => setMobileDetailOpen(false)}
          />
        </div>
      )}

      {/* Mobile Bottom Navigation */}
      <BottomNav
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          setMobileDetailOpen(false);
        }}
        dueCount={globalDueCount}
      />

      {/* Add / Edit Slide-Over Drawer / Bottom Sheet */}
      <LeadDrawer
        isOpen={drawerOpen}
        editingLead={editingLead}
        onClose={() => setDrawerOpen(false)}
        onSave={handleSaveLead}
        onSelectExistingLead={(existingId) => {
          const match = leads.find((l) => l.id === existingId);
          setSelectedLeadId(existingId);
          setMobileDetailOpen(true);
          setActiveTab(match?.status === "Not Interested" ? "archive" : "all");
        }}
      />

      {/* Log Call Modal */}
      <CallLogModal
        lead={callModalLead}
        onClose={() => setCallModalLead(null)}
        onSubmit={handleLogCallSubmit}
      />

      {/* AI Voice / Call Recording Modal */}
      <AIVoiceModal
        isOpen={aiModalOpen}
        targetLead={aiTargetLead}
        allLeads={leads}
        initialPhone={aiInitialPhone}
        initialMode={aiInitialMode}
        initialFilePath={aiInitialFilePath}
        onClose={() => {
          setAiModalOpen(false);
          setAiInitialFilePath(null);
        }}
        onSaveExtracted={handleSaveAiExtracted}
      />

      {/* Blocking Forced In-App Android APK Update Popup */}
      {availableApkUpdate && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/75 backdrop-blur-[2px]" />
          <div className="relative z-10 w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-3.5">
            <div className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
              Required Update · v{availableApkUpdate.versionName}
            </div>
            <h3 className="text-base font-semibold text-slate-900">
              Update ASCII LeadDesk to Continue
            </h3>
            <p className="text-xs leading-relaxed text-slate-600">
              {availableApkUpdate.notes ||
                "Includes required Android call-sync and updater improvements. Please install this update before continuing."}
            </p>

            {/* Green Download / Install Progress Bar with Percentage */}
            {apkProgress && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-emerald-900">
                    {apkProgress.phase === "installing"
                      ? "Installing update..."
                      : "Downloading update..."}
                  </span>
                  <span className="text-emerald-700 tabular-nums">
                    {apkProgress.percent}%
                    {apkProgress.sizeLabel ? ` (${apkProgress.sizeLabel})` : ""}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-emerald-100">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-200 ease-out"
                    style={{ width: `${Math.max(4, Math.min(100, apkProgress.percent))}%` }}
                  />
                </div>
              </div>
            )}

            {apkUpdateStatus && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  apkSignatureMismatch
                    ? "border-red-200 bg-red-50 text-red-900"
                    : "border-amber-200 bg-amber-50 text-amber-900"
                }`}
              >
                {apkUpdateStatus}
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={apkUpdating}
                onClick={async () => {
                  setApkUpdating(true);
                  setApkSignatureMismatch(false);
                  setApkUpdateStatus(null);
                  setApkProgress({ percent: 2, phase: "downloading" });

                  let receivedNativeEvent = false;
                  let lastRealProgressAt = Date.now();
                  let lastBytes = 0;

                  const unsub = onApkDownloadProgress((ev) => {
                    if (typeof ev?.percent !== "number" || ev.percent <= 0) return;
                    receivedNativeEvent = true;
                    const curBytes = ev.downloadedBytes || 0;
                    if (curBytes > lastBytes || ev.phase === "installing") {
                      lastBytes = curBytes;
                      lastRealProgressAt = Date.now();
                    }
                    const sizeLabel =
                      ev.downloadedBytes && ev.totalBytes && ev.totalBytes > 0
                        ? `${(ev.downloadedBytes / (1024 * 1024)).toFixed(1)}/${(
                            ev.totalBytes /
                            (1024 * 1024)
                          ).toFixed(1)} MB`
                        : ev.downloadedBytes
                        ? `${(ev.downloadedBytes / (1024 * 1024)).toFixed(1)} MB`
                        : undefined;
                    setApkProgress({
                      percent: Math.max(1, Math.min(100, Math.round(ev.percent))),
                      phase: ev.phase,
                      sizeLabel,
                    });
                  });

                  // Monitor stalls + fallback ticker for older APKs without progress events
                  const fallbackTimer = window.setInterval(() => {
                    if (receivedNativeEvent) {
                      const stalledMs = Date.now() - lastRealProgressAt;
                      if (stalledMs > 12_000) {
                        setApkUpdateStatus(
                          lastBytes === 0
                            ? "Download did not start. Tap 'Download APK in Browser' below for instant install."
                            : "Download stalled on slow connection. Tap 'Download APK in Browser' below."
                        );
                        setApkUpdating(false);
                      }
                      return;
                    }
                    setApkProgress((prev) => {
                      if (!prev) return { percent: 8, phase: "downloading" };
                      if (prev.percent >= 95) return prev;
                      const step = prev.percent < 60 ? 6 : prev.percent < 85 ? 3 : 1;
                      const nextPct = Math.min(95, prev.percent + step);
                      return {
                        ...prev,
                        percent: nextPct,
                        sizeLabel: `${((nextPct / 100) * 4.7).toFixed(1)}/4.7 MB`,
                      };
                    });
                  }, 1000);

                  try {
                    const proxyApkUrl = `${API_BASE_URL}/api/app-version/download`;
                    const res = await installNativeApkUpdate(proxyApkUrl);
                    if (res?.needsInstallPermission) {
                      setApkProgress(null);
                      setApkUpdateStatus(
                        "Allow 'Install unknown apps' in Android Settings, then tap Update Now again."
                      );
                    } else if (res?.failed) {
                      setApkProgress(null);
                      setApkSignatureMismatch(Boolean(res.signatureMismatch));
                      setApkUpdateStatus(
                        res.signatureMismatch
                          ? "Old app signature mismatch! Tap 'Download APK in Browser' below, uninstall old ASCII LeadDesk once, and install the new APK. Future updates will install automatically."
                          : res.errorMessage || "Update was not completed. Try again or use Browser download."
                      );
                    } else if (res?.installed) {
                      setApkProgress({ percent: 100, phase: "installing" });
                      setApkUpdateStatus(null);
                      setAvailableApkUpdate(null);
                    } else {
                      setApkProgress({ percent: 100, phase: "installing" });
                      setApkUpdateStatus(
                        "Installer opened — tap 'Update'. If Android says 'App not installed', uninstall the old app once and install via the Browser button below."
                      );
                    }
                  } catch (err) {
                    setApkProgress(null);
                    setApkUpdateStatus(
                      err instanceof Error ? err.message : "Failed to download update."
                    );
                  } finally {
                    window.clearInterval(fallbackTimer);
                    unsub();
                    setApkUpdating(false);
                  }
                }}
                className="h-11 w-full rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-70 cursor-pointer"
              >
                {apkUpdating
                  ? apkProgress?.phase === "installing"
                    ? "Installing (100%)..."
                    : `Updating (${apkProgress?.percent ?? 0}%)...`
                  : "Update Now"}
              </button>
              <a
                href={availableApkUpdate.apkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-10 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Download APK in Browser (Fallback)
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
