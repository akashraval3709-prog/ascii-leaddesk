import { Lead, LeadStatus } from "../types";
import { classifyFollowUp, formatFollowUpLabel } from "../utils/dates";

const STATUS_STYLES: Record<LeadStatus, string> = {
  New: "bg-sky-50 text-sky-800 border-sky-200",
  Interested: "bg-indigo-50 text-indigo-800 border-indigo-200",
  "Follow-Up": "bg-amber-50 text-amber-800 border-amber-200",
  Converted: "bg-emerald-50 text-emerald-800 border-emerald-200",
  "Not Interested": "bg-slate-100 text-slate-600 border-slate-200",
};

export function StatusBadge({ status }: { status: LeadStatus }) {
  const style = STATUS_STYLES[status] || STATUS_STYLES.New;
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium leading-tight ${style}`}
    >
      {status}
    </span>
  );
}

export function FollowUpBadge({ lead }: { lead: Lead }) {
  const bucket = classifyFollowUp(lead);
  if (!lead.next_follow_up_at) {
    return (
      <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-500">
        No follow-up set
      </span>
    );
  }

  const label = formatFollowUpLabel(lead.next_follow_up_at);

  if (bucket === "overdue") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 tabular-nums">
        <span className="h-1.5 w-1.5 rounded-full bg-red-600" />
        Overdue · {label}
      </span>
    );
  }

  if (bucket === "today") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 tabular-nums">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-600" />
        Due · {label}
      </span>
    );
  }

  if (bucket === "upcoming") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-700 tabular-nums">
        {label}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-500 tabular-nums">
      {label}
    </span>
  );
}
