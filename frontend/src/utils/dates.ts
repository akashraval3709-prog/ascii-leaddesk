import { Lead } from "../types";

export type FollowUpBucket = "overdue" | "today" | "upcoming" | "none";

export function classifyFollowUp(lead: Lead, now: Date = new Date()): FollowUpBucket {
  if (!lead.next_follow_up_at) return "none";
  if (lead.status === "Not Interested" || lead.status === "Converted") return "none";

  const target = new Date(lead.next_follow_up_at);
  if (Number.isNaN(target.getTime())) return "none";

  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);

  if (target.getTime() < now.getTime()) {
    return "overdue";
  }
  if (target.getTime() <= endOfToday.getTime()) {
    return "today";
  }
  return "upcoming";
}

export function formatFollowUpLabel(isoString: string | null): string {
  if (!isoString) return "Not scheduled";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "Invalid date";

  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((startTarget.getTime() - startToday.getTime()) / (1000 * 60 * 60 * 24));

  const timeStr = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  if (diffDays === 0) return `Today, ${timeStr}`;
  if (diffDays === 1) return `Tomorrow, ${timeStr}`;
  if (diffDays === -1) return `Yesterday, ${timeStr}`;

  const dateStr = d.toLocaleDateString([], { day: "numeric", month: "short" });
  return `${dateStr}, ${timeStr}`;
}

export function formatDateTimeShort(isoString: string): string {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Format an ISO UTC string into `YYYY-MM-DDTHH:mm` for `<input type="datetime-local">` */
export function toLocalDateTimeInputValue(isoString: string | null | undefined): string {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

/** Convert `<input type="datetime-local">` value to UTC ISO string */
export function fromLocalDateTimeInputValue(localVal: string): string | null {
  if (!localVal.trim()) return null;
  const d = new Date(localVal);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export interface QuickFollowUpChip {
  label: string;
  getDate: () => Date;
}

export const QUICK_FOLLOW_UP_CHIPS: QuickFollowUpChip[] = [
  {
    label: "Tomorrow 10 AM",
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(10, 0, 0, 0);
      return d;
    },
  },
  {
    label: "+2 Days",
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() + 2);
      d.setHours(10, 30, 0, 0);
      return d;
    },
  },
  {
    label: "+3 Days",
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() + 3);
      d.setHours(10, 30, 0, 0);
      return d;
    },
  },
  {
    label: "+1 Week",
    getDate: () => {
      const d = new Date();
      d.setDate(d.getDate() + 7);
      d.setHours(10, 30, 0, 0);
      return d;
    },
  },
];
