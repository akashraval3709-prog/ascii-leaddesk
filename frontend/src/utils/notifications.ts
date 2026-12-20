import { Lead } from "../types";
import { classifyFollowUp, formatFollowUpLabel } from "./dates";

const STORAGE_ENABLED_KEY = "ascii_leaddesk_notifications_enabled_v1";
const STORAGE_NOTIFIED_MAP_KEY = "ascii_leaddesk_notified_leads_v1";

export function isNotificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function getNotificationsEnabled(): boolean {
  if (!isNotificationsSupported()) return false;
  if (Notification.permission !== "granted") return false;
  return localStorage.getItem(STORAGE_ENABLED_KEY) === "true";
}

export function setNotificationsEnabledPref(enabled: boolean): void {
  localStorage.setItem(STORAGE_ENABLED_KEY, enabled ? "true" : "false");
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!isNotificationsSupported()) return "denied";
  const result = await Notification.requestPermission();
  if (result === "granted") {
    setNotificationsEnabledPref(true);
  }
  return result;
}

export function sendTestNotification(): void {
  if (!isNotificationsSupported() || Notification.permission !== "granted") return;
  new Notification("ASCII LeadDesk Reminders Active", {
    body: "You will be notified here when client follow-ups come due.",
    icon: "./icons/icon-192.png",
    tag: "ascii-leaddesk-test",
  });
}

function getNotifiedMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_NOTIFIED_MAP_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveNotifiedMap(map: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_NOTIFIED_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Checks due/overdue leads and fires at most one notification per lead+schedule timestamp.
 */
export function checkAndNotifyDueLeads(leads: Lead[]): void {
  if (!getNotificationsEnabled()) return;

  const now = new Date();
  const notifiedMap = getNotifiedMap();
  let changed = false;

  for (const lead of leads) {
    if (!lead.next_follow_up_at) continue;
    const bucket = classifyFollowUp(lead, now);
    if (bucket !== "overdue" && bucket !== "today") continue;

    const targetTime = new Date(lead.next_follow_up_at).getTime();
    // Trigger notification if follow-up is within the next 15 minutes or already due
    if (targetTime - now.getTime() > 15 * 60 * 1000) continue;

    const key = String(lead.id);
    if (notifiedMap[key] === lead.next_follow_up_at) continue;

    const prefix = bucket === "overdue" ? "Overdue Follow-Up" : "Follow-Up Due";
    new Notification(`${prefix}: ${lead.business_name}`, {
      body: `${lead.contact_person ? lead.contact_person + " • " : ""}${lead.phone} (${formatFollowUpLabel(
        lead.next_follow_up_at
      )})`,
      icon: "./icons/icon-192.png",
      tag: `lead-${lead.id}-${lead.next_follow_up_at}`,
    });

    notifiedMap[key] = lead.next_follow_up_at;
    changed = true;
  }

  if (changed) {
    saveNotifiedMap(notifiedMap);
  }
}
