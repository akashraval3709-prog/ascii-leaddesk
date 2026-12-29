import { Bell, LogOut, Mic, Plus, RefreshCw, Search, WifiOff, X } from "lucide-react";
import { NavTab } from "../types";

interface TopBarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  search: string;
  onSearchChange: (val: string) => void;
  onAddLead: () => void;
  onOpenAiVoice: () => void;
  dueCount: number;
  archiveCount: number;
  isOfflineCache: boolean;
  pendingSyncCount: number;
  isSyncing: boolean;
  onSyncNow: () => void;
  notificationsEnabled: boolean;
  userName?: string;
  onLogout?: () => void;
}

export function TopBar({
  activeTab,
  onSelectTab,
  search,
  onSearchChange,
  onAddLead,
  onOpenAiVoice,
  dueCount,
  archiveCount,
  isOfflineCache,
  pendingSyncCount,
  isSyncing,
  onSyncNow,
  notificationsEnabled,
  userName,
  onLogout,
}: TopBarProps) {
  const navItems: { id: NavTab; label: string; badge?: number }[] = [
    { id: "today", label: "Today", badge: dueCount > 0 ? dueCount : undefined },
    { id: "all", label: "All Leads" },
    { id: "pipeline", label: "Pipeline" },
    { id: "archive", label: "Not Interested", badge: archiveCount > 0 ? archiveCount : undefined },
    { id: "app", label: "App & Ignore" },
    { id: "export", label: "Export" },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/90 pt-safe">
      <div className="mx-auto max-w-7xl px-3 sm:px-6">
        {/* Top row: Brand, Desktop Nav, Status & Add Lead */}
        <div className="flex h-14 items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white shadow-xs">
              A
              <span className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="whitespace-nowrap text-sm sm:text-base font-semibold tracking-tight text-slate-900">
                  ASCII LeadDesk
                </h1>
                {notificationsEnabled && (
                  <span
                    title="Follow-up browser notifications enabled"
                    className="hidden sm:inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200"
                  >
                    <Bell className="mr-1 h-3 w-3" />
                    Alerts On
                  </span>
                )}
              </div>
              <p className="whitespace-nowrap text-[10px] sm:text-[11px] font-medium uppercase tracking-wider text-slate-500">
                ASCII WEB STUDIO
              </p>
            </div>
          </div>

          {/* Desktop navigation */}
          <nav className="hidden lg:flex items-center gap-1" aria-label="Primary">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <span>{item.label}</span>
                  {item.badge !== undefined && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none ${
                        active ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {(isOfflineCache || pendingSyncCount > 0) && (
              <button
                type="button"
                onClick={onSyncNow}
                disabled={isSyncing}
                title="Sync local changes with server"
                className="inline-flex h-9 sm:h-10 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2 sm:px-2.5 text-xs font-medium text-amber-800 hover:bg-amber-100 cursor-pointer"
              >
                {isOfflineCache ? (
                  <WifiOff className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                )}
                <span className="hidden sm:inline">
                  {pendingSyncCount > 0 ? `${pendingSyncCount} Pending` : "Offline Cache"}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenAiVoice}
              title="Log call with AI Voice Note or Recording"
              className="inline-flex h-9 w-9 sm:h-10 sm:w-auto items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white sm:px-3 text-xs sm:text-sm font-medium text-slate-800 shadow-xs transition hover:bg-slate-50 active:scale-[0.99] cursor-pointer"
            >
              <Mic className="h-4 w-4 text-slate-700" />
              <span className="hidden sm:inline">AI Voice</span>
            </button>

            <button
              type="button"
              onClick={onAddLead}
              className="inline-flex h-9 sm:h-10 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 sm:px-3.5 text-xs sm:text-sm font-medium text-white shadow-xs transition hover:bg-slate-800 active:scale-[0.99] cursor-pointer"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span>Add Lead</span>
            </button>

            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title={userName ? `Logged in as ${userName} — Logout` : "Logout"}
                aria-label="Logout"
                className="inline-flex h-9 w-9 sm:h-10 sm:w-auto items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white sm:px-2.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-red-600 cursor-pointer"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span className="hidden xl:inline">{userName ? userName.split(" ")[0] : "Logout"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Search row */}
        <div className="pb-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search business, phone, or note..."
              aria-label="Search leads"
              className="h-11 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-9 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-slate-400 focus:bg-white focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
