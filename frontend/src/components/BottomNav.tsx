import { CalendarClock, Download, Kanban, Smartphone, Users } from "lucide-react";
import { isAndroidNativeApp } from "../native/callWatcher";
import { NavTab } from "../types";

interface BottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  dueCount: number;
}

export function BottomNav({ activeTab, onSelectTab, dueCount }: BottomNavProps) {
  const isAndroid = isAndroidNativeApp();
  const tabs: { id: NavTab; label: string; icon: typeof CalendarClock; badge?: number }[] = [
    {
      id: "today",
      label: "Today",
      icon: CalendarClock,
      badge: dueCount > 0 ? dueCount : undefined,
    },
    { id: "all", label: "Leads", icon: Users },
    { id: "pipeline", label: "Pipeline", icon: Kanban },
    { id: "app", label: isAndroid ? "App Sync" : "Install", icon: Smartphone },
    { id: "export", label: "Export", icon: Download },
  ];

  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/90 lg:hidden pb-safe"
    >
      <div className="mx-auto grid max-w-lg grid-cols-5">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive =
            activeTab === tab.id || (tab.id === "all" && activeTab === "archive");
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`relative flex min-h-[56px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                isActive ? "text-slate-900" : "text-slate-500 hover:text-slate-800"
              }`}
            >
              <div className="relative">
                <Icon className={`h-5 w-5 ${isActive ? "stroke-[2.2]" : "stroke-[1.75]"}`} />
                {tab.badge !== undefined && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white tabular-nums">
                    {tab.badge > 99 ? "99+" : tab.badge}
                  </span>
                )}
              </div>
              <span className="truncate max-w-full">{tab.label}</span>
              {isActive && (
                <span className="absolute top-0 h-0.5 w-8 rounded-full bg-slate-900" />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
