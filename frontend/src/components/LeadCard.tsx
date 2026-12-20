import { History, MessageCircle, Phone, PhoneCall } from "lucide-react";
import { Lead } from "../types";
import { buildTelLink, buildWhatsAppLink, WHATSAPP_TEMPLATES } from "../utils/phone";
import { FollowUpBadge, StatusBadge } from "./StatusBadge";

interface LeadCardProps {
  lead: Lead;
  selected: boolean;
  onSelect: (lead: Lead) => void;
  onQuickLogCall: (lead: Lead) => void;
}

export function LeadCard({ lead, selected, onSelect, onQuickLogCall }: LeadCardProps) {
  const waRaw = lead.whatsapp_same_as_phone ? lead.phone : lead.whatsapp_number || lead.phone;
  const waMessage = WHATSAPP_TEMPLATES[0].buildMessage(lead.business_name, lead.contact_person);
  const callCount = lead.call_logs?.length || 0;

  return (
    <article
      onClick={() => onSelect(lead)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(lead);
        }
      }}
      className={`group rounded-xl border bg-white p-3.5 sm:p-4 transition-all cursor-pointer ${
        selected
          ? "border-slate-200 lg:border-slate-900 lg:ring-1 lg:ring-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.03)] lg:shadow-xs"
          : "border-slate-200 hover:border-slate-300 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[15px] font-semibold text-slate-900">
              {lead.business_name}
            </h3>
            {lead._pendingSync && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                Pending Sync
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-500 tabular-nums">
            {lead.contact_person ? `${lead.contact_person} · ` : ""}
            {lead.phone}
          </p>
        </div>
        <StatusBadge status={lead.status} />
      </div>

      {lead.summary && (
        <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-slate-600">
          {lead.summary}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <FollowUpBadge lead={lead} />
        {callCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 tabular-nums">
            <History className="h-3.5 w-3.5" />
            {callCount} {callCount === 1 ? "call" : "calls"}
          </span>
        )}
      </div>

      {/* Quick 1-tap outreach actions */}
      <div
        className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <a
          href={buildTelLink(lead.phone)}
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-800 transition hover:bg-slate-100 active:bg-slate-200"
        >
          <Phone className="h-3.5 w-3.5 text-slate-600" />
          <span>Call</span>
        </a>
        <a
          href={buildWhatsAppLink(waRaw, waMessage)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100/80 active:bg-emerald-100"
        >
          <MessageCircle className="h-3.5 w-3.5 text-emerald-700" />
          <span>WhatsApp</span>
        </a>
        <button
          type="button"
          onClick={() => onQuickLogCall(lead)}
          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-800 transition hover:bg-slate-50 active:bg-slate-100 cursor-pointer"
        >
          <PhoneCall className="h-3.5 w-3.5 text-slate-600" />
          <span>Log Call</span>
        </button>
      </div>
    </article>
  );
}
