import { Phone, PhoneCall } from "lucide-react";
import { LEAD_STATUSES, Lead, LeadStatus } from "../types";
import { buildTelLink } from "../utils/phone";
import { FollowUpBadge, StatusBadge } from "./StatusBadge";

interface PipelineViewProps {
  leads: Lead[];
  onSelectLead: (lead: Lead) => void;
  onQuickLogCall: (lead: Lead) => void;
}

export function PipelineView({ leads, onSelectLead, onQuickLogCall }: PipelineViewProps) {
  const columns: { status: LeadStatus; items: Lead[] }[] = LEAD_STATUSES.map((status) => ({
    status,
    items: leads.filter((l) => l.status === status),
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Lead Pipeline</h2>
          <p className="text-xs text-slate-500">
            Overview across all stages ({leads.length} matching leads)
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-5">
        {columns.map((col) => (
          <section
            key={col.status}
            className="flex flex-col rounded-xl border border-slate-200 bg-slate-100/60 p-3"
          >
            <div className="mb-3 flex items-center justify-between">
              <StatusBadge status={col.status} />
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 border border-slate-200 tabular-nums">
                {col.items.length}
              </span>
            </div>

            {col.items.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-white/60 p-4 text-center text-xs text-slate-400">
                No leads
              </div>
            ) : (
              <div className="space-y-2.5">
                {col.items.map((lead) => (
                  <div
                    key={lead.id}
                    onClick={() => onSelectLead(lead)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectLead(lead);
                      }
                    }}
                    className="rounded-lg border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-slate-300 cursor-pointer"
                  >
                    <h3 className="truncate text-sm font-semibold text-slate-900">
                      {lead.business_name}
                    </h3>
                    <p className="mt-0.5 truncate text-xs text-slate-500 tabular-nums">
                      {lead.contact_person ? `${lead.contact_person} · ` : ""}
                      {lead.phone}
                    </p>
                    <div className="mt-2">
                      <FollowUpBadge lead={lead} />
                    </div>
                    <div
                      className="mt-2.5 flex items-center gap-1.5 border-t border-slate-100 pt-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <a
                        href={buildTelLink(lead.phone)}
                        className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Phone className="h-3 w-3" />
                        <span>Call</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => onQuickLogCall(lead)}
                        className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <PhoneCall className="h-3 w-3" />
                        <span>Log</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
