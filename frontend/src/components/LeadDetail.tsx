import { useEffect, useState } from "react";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  Edit3,
  FileText,
  History,
  Languages,
  MessageCircle,
  Mic,
  Phone,
  PhoneCall,
  Trash2,
  User,
  X,
} from "lucide-react";
import {
  setPreferredSummaryLang,
  translateTexts,
} from "../api/client";
import { Lead } from "../types";
import { formatDateTimeShort, QUICK_FOLLOW_UP_CHIPS } from "../utils/dates";
import { buildTelLink, buildWhatsAppLink, WHATSAPP_TEMPLATES } from "../utils/phone";
import { FollowUpBadge, StatusBadge } from "./StatusBadge";

interface LeadDetailProps {
  lead: Lead;
  onEdit: (lead: Lead) => void;
  onLogCall: (lead: Lead) => void;
  onAiVoiceLog: (lead: Lead) => void;
  onRecordingDeleted?: () => void;
  onQuickReschedule: (lead: Lead, nextIso: string) => Promise<void>;
  onDelete: (lead: Lead) => Promise<void>;
  onCloseMobile?: () => void;
}

export function LeadDetail({
  lead,
  onEdit,
  onLogCall,
  onAiVoiceLog,
  onQuickReschedule,
  onDelete,
  onCloseMobile,
}: LeadDetailProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState(WHATSAPP_TEMPLATES[0].id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOrder, setHistoryOrder] = useState<"asc" | "desc">("desc");
  const [viewLang, setViewLang] = useState<"en" | "gu">("en");
  const [translatingLang, setTranslatingLang] = useState<"en" | "gu" | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [translatedMap, setTranslatedMap] = useState<Record<string, Record<string, string>>>({});

  const containsGujarati = (text?: string | null) =>
    Boolean(text && /[\u0A80-\u0AFF]/.test(text));

  const cacheVersion = `${lead.id}:${lead.updated_at}:${lead.call_logs?.length || 0}`;

  useEffect(() => {
    setTranslateError(null);
    setTranslatingLang(null);
    setHistoryOpen(false);
    setViewLang(containsGujarati(lead.summary) ? "gu" : "en");
  }, [lead.id]);

  async function handleSwitchLanguage(nextLang: "en" | "gu") {
    setTranslateError(null);
    const cacheKey = `${cacheVersion}:${nextLang}`;
    if (translatedMap[cacheKey]) {
      setViewLang(nextLang);
      setPreferredSummaryLang(nextLang);
      return;
    }

    const entries: { key: string; text: string }[] = [];
    if (lead.summary && lead.summary.trim()) {
      entries.push({ key: "summary", text: lead.summary });
    }
    for (const log of lead.call_logs || []) {
      if (log.note && log.note.trim()) {
        entries.push({ key: `note:${log.id}`, text: log.note });
      }
      if (log.transcript && log.transcript.trim()) {
        entries.push({ key: `tr:${log.id}`, text: log.transcript });
      }
    }
    if (entries.length === 0) {
      setViewLang(nextLang);
      setPreferredSummaryLang(nextLang);
      return;
    }

    // Instant zero-API switch back to canonical English when stored text is not Gujarati
    const hasGujaratiStored = entries.some((e) => containsGujarati(e.text));
    if (nextLang === "en" && !hasGujaratiStored) {
      setViewLang("en");
      setPreferredSummaryLang("en");
      return;
    }
    // Instant zero-API switch to Gujarati when stored text is already Gujarati
    if (nextLang === "gu" && hasGujaratiStored && !entries.some((e) => !containsGujarati(e.text))) {
      setViewLang("gu");
      setPreferredSummaryLang("gu");
      return;
    }

    setTranslatingLang(nextLang);
    try {
      const translated = await translateTexts(
        entries.map((e) => e.text),
        nextLang
      );
      const bucket: Record<string, string> = {};
      entries.forEach((e, idx) => {
        bucket[e.key] = translated[idx] ?? e.text;
      });
      setTranslatedMap((prev) => ({ ...prev, [cacheKey]: bucket }));
      setViewLang(nextLang);
      setPreferredSummaryLang(nextLang);
    } catch (err) {
      setTranslateError(err instanceof Error ? err.message : "Translation failed.");
    } finally {
      setTranslatingLang(null);
    }
  }

  const activeCache = translatedMap[`${cacheVersion}:${viewLang}`];
  const sanitizeGuDisplay = (text?: string | null) =>
    text
      ? text
          .normalize("NFC")
          .replace(/\u25cc|\ufeff|\u200b/g, "")
          .replace(/\u0acd{2,}/g, "\u0acd")
          .replace(/([\u0abe-\u0acd])\1+/g, "$1")
          .replace(/\u0acd(?=[\u0abe-\u0acc])/g, "")
          .replace(/([\u0abe-\u0acc])\u0acd/g, "$1")
      : text;
  const displaySummary = sanitizeGuDisplay((activeCache && activeCache.summary) || lead.summary);

  const sortedAscCalls = [...(lead.call_logs || [])].sort(
    (a, b) => new Date(a.called_at).getTime() - new Date(b.called_at).getTime()
  );
  const numberedCalls = sortedAscCalls.map((log, idx) => ({
    log,
    callNumber: idx + 1,
  }));
  const orderedHistoryCalls =
    historyOrder === "asc" ? numberedCalls : [...numberedCalls].reverse();
  const latestCallEntry =
    numberedCalls.length > 0 ? numberedCalls[numberedCalls.length - 1] : null;

  const waRaw = lead.whatsapp_same_as_phone ? lead.phone : lead.whatsapp_number || lead.phone;
  const activeTemplate =
    WHATSAPP_TEMPLATES.find((t) => t.id === selectedTemplateId) || WHATSAPP_TEMPLATES[0];
  const waMessage = activeTemplate.buildMessage(lead.business_name, lead.contact_person);

  async function handleChipClick(getDate: () => Date) {
    setRescheduling(true);
    try {
      await onQuickReschedule(lead, getDate().toISOString());
    } finally {
      setRescheduling(false);
    }
  }

  async function handleConfirmDelete() {
    setDeleting(true);
    try {
      await onDelete(lead);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div className="flex h-full flex-col bg-white">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-6 pt-safe">
        <div className="flex items-start gap-2.5 min-w-0">
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Back to leads"
              className="mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 lg:hidden cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={lead.status} />
              {lead._pendingSync && (
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                  Pending Sync
                </span>
              )}
            </div>
            <h2 className="mt-2 text-lg font-semibold tracking-tight text-slate-900">
              {lead.business_name}
            </h2>
            {lead.contact_person && (
              <p className="mt-0.5 flex items-center gap-1.5 text-sm text-slate-600">
                <User className="h-3.5 w-3.5 text-slate-400" />
                <span>{lead.contact_person}</span>
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onEdit(lead)}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Edit3 className="h-3.5 w-3.5" />
            <span>Edit</span>
          </button>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 space-y-5">
        {/* Direct Contact Cards */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <a
            href={buildTelLink(lead.phone)}
            className="flex min-h-[56px] items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 transition hover:border-slate-300 hover:bg-slate-100/70"
          >
            <div className="min-w-0">
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Call Phone
              </div>
              <div className="truncate text-sm font-semibold text-slate-900 tabular-nums">
                {lead.phone}
              </div>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Phone className="h-4 w-4" />
            </div>
          </a>

          <a
            href={buildWhatsAppLink(waRaw, waMessage)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-[56px] items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 transition hover:border-emerald-300 hover:bg-emerald-50"
          >
            <div className="min-w-0">
              <div className="text-[11px] font-medium uppercase tracking-wider text-emerald-700">
                WhatsApp {lead.whatsapp_same_as_phone ? "(Same)" : ""}
              </div>
              <div className="truncate text-sm font-semibold text-emerald-950 tabular-nums">
                {waRaw}
              </div>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <MessageCircle className="h-4 w-4" />
            </div>
          </a>
        </div>

        {/* WhatsApp quick message template selector */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700">WhatsApp Quick Template</span>
            <a
              href={buildWhatsAppLink(waRaw, waMessage)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-emerald-700 hover:underline"
            >
              Send Template →
            </a>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {WHATSAPP_TEMPLATES.map((tpl) => {
              const active = tpl.id === selectedTemplateId;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setSelectedTemplateId(tpl.id)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    active
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {tpl.label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-600 bg-white rounded-lg border border-slate-200/80 p-2.5">
            {waMessage}
          </p>
        </div>

        {/* Next Follow-Up + 1-tap quick reschedule */}
        <div className="rounded-xl border border-slate-200 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <CalendarClock className="h-3.5 w-3.5" />
              <span>Next Follow-Up</span>
            </div>
            <FollowUpBadge lead={lead} />
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {QUICK_FOLLOW_UP_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={rescheduling}
                onClick={() => handleChipClick(chip.getDate)}
                className="inline-flex h-8 items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Conversation Summary */}
        <div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Conversation Summary
            </h3>
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <Languages className="ml-1.5 h-3 w-3 text-slate-500" />
              <button
                type="button"
                disabled={translatingLang !== null}
                onClick={() => handleSwitchLanguage("en")}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition cursor-pointer ${
                  viewLang === "en"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {translatingLang === "en" ? "..." : "EN"}
              </button>
              <button
                type="button"
                disabled={translatingLang !== null}
                onClick={() => handleSwitchLanguage("gu")}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition cursor-pointer ${
                  viewLang === "gu"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {translatingLang === "gu" ? "..." : "ગુજ"}
              </button>
            </div>
          </div>
          {translatingLang && (
            <p className="mt-1 text-[11px] font-medium text-emerald-700">
              Translating to {translatingLang === "gu" ? "Gujarati..." : "English..."}
            </p>
          )}
          {translateError && (
            <p className="mt-1 text-[11px] text-red-600">{translateError}</p>
          )}
          <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 text-sm leading-relaxed text-slate-700 space-y-1.5">
            {displaySummary ? (
              (() => {
                // Normalize even flattened single-paragraph summaries into clean sections & bullets
                const normalized = displaySummary
                  .replace(/\s*(Main Topics Discussed:|Key Numbers \/ Budget:|Decisions Taken:|Next Steps \/ Action Items:|ચર્ચા કરેલા મુખ્ય વિષયો:|મુખ્ય ચર્ચાઓ:|મુખ્ય નંબરો \/ બજેટ:|લીધેલા નિર્ણયો:|આગળનાં પગલાં \/ કરવાનાં કામ:|આગામી પગલાં:)/g, "\n\n$1\n")
                  .replace(/\s*•\s*/g, "\n• ")
                  .replace(/\n{3,}/g, "\n\n")
                  .trim();

                return normalized.split("\n").map((rawLine, idx) => {
                  const line = rawLine.trim();
                  if (!line) return <div key={idx} className="h-1" />;
                  if (line.startsWith("•")) {
                    const body = line.slice(1).trim();
                    return (
                      <div key={idx} className="flex items-start gap-2 pl-1 text-[13px] leading-relaxed text-slate-700">
                        <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-slate-900" />
                        <span className="min-w-0 flex-1">{body}</span>
                      </div>
                    );
                  }
                  if (line.endsWith(":") && line.length < 48) {
                    return (
                      <div key={idx} className="pt-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-900">
                        {line.slice(0, -1)}
                      </div>
                    );
                  }
                  if (
                    line.startsWith("Call Type:") ||
                    line.startsWith("કોલનો પ્રકાર:") ||
                    line.startsWith("કોલ પ્રકાર:")
                  ) {
                    const [label, ...rest] = line.split(":");
                    return (
                      <div key={idx} className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs">
                        <span className="font-semibold text-slate-500">{label}:</span>
                        <span className="font-semibold text-slate-900">{rest.join(":").trim()}</span>
                      </div>
                    );
                  }
                  return (
                    <p key={idx} className="text-[13px] leading-relaxed text-slate-700">
                      {line}
                    </p>
                  );
                });
              })()
            ) : (
              <span className="italic text-slate-400">No notes added yet. Tap Edit to add context.</span>
            )}
          </div>
        </div>

        {/* Call History */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Call History ({lead.call_logs?.length || 0})
            </h3>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onAiVoiceLog(lead)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>AI Voice</span>
              </button>
              <button
                type="button"
                onClick={() => onLogCall(lead)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                <PhoneCall className="h-3.5 w-3.5" />
                <span>Log Call</span>
              </button>
            </div>
          </div>

          {!latestCallEntry ? (
            <div className="mt-2.5 rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              No calls logged yet. Tap <strong>Log Call</strong> or <strong>AI Voice</strong> after your outreach.
            </div>
          ) : (
            <div className="mt-3 space-y-2.5">
              {/* Compact History Button Link */}
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-3 text-left transition hover:border-slate-300 hover:bg-slate-100 cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
                    <History className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      View Full Call History ({numberedCalls.length})
                    </div>
                    <div className="truncate text-[11px] text-slate-500">
                      Latest call first · full timeline with date &amp; time
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
              </button>

              {/* Latest Call Preview Card */}
              <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.02)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center rounded-md bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-white">
                      Latest · Call #{latestCallEntry.callNumber}
                    </span>
                    <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-800">
                      {latestCallEntry.log.outcome}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {formatDateTimeShort(latestCallEntry.log.called_at)}
                  </span>
                </div>
                {(activeCache?.[`note:${latestCallEntry.log.id}`] || latestCallEntry.log.note) && (
                  <p className="text-xs leading-relaxed text-slate-600 whitespace-pre-wrap">
                    {activeCache?.[`note:${latestCallEntry.log.id}`] || latestCallEntry.log.note}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Metadata & Danger Zone */}
        <div className="border-t border-slate-200 pt-4 flex items-center justify-between gap-3">
          <div className="text-[11px] text-slate-400 tabular-nums">
            Updated {formatDateTimeShort(lead.updated_at)}
          </div>

          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-red-600 hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Lead</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="h-9 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex h-9 items-center gap-1 rounded-lg bg-red-600 px-3 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{deleting ? "Deleting..." : "Confirm Delete"}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Ordered Call History Timeline Sheet / Modal */}
      {historyOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center p-0 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setHistoryOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl sm:border sm:border-slate-200">
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3.5 sm:px-5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
                  <History className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-slate-900">
                    Call History — {lead.business_name}
                  </h3>
                  <p className="truncate text-[11px] text-slate-500">
                    {numberedCalls.length} saved call{numberedCalls.length === 1 ? "" : "s"} ·{" "}
                    {historyOrder === "asc" ? "Call #1 on top" : "Latest on top"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                aria-label="Close call history"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Toolbar: Order Toggle + EN / ગુજ */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 sm:px-5">
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setHistoryOrder("desc")}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                    historyOrder === "desc"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Latest First
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryOrder("asc")}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                    historyOrder === "asc"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  1 → {numberedCalls.length} (Oldest)
                </button>
              </div>

              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
                <Languages className="ml-1 h-3 w-3 text-slate-500" />
                <button
                  type="button"
                  disabled={translatingLang !== null}
                  onClick={() => handleSwitchLanguage("en")}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                    viewLang === "en" ? "bg-slate-900 text-white" : "text-slate-600"
                  }`}
                >
                  {translatingLang === "en" ? "..." : "EN"}
                </button>
                <button
                  type="button"
                  disabled={translatingLang !== null}
                  onClick={() => handleSwitchLanguage("gu")}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                    viewLang === "gu" ? "bg-slate-900 text-white" : "text-slate-600"
                  }`}
                >
                  {translatingLang === "gu" ? "..." : "ગુજ"}
                </button>
              </div>
            </div>

            {/* Ordered Timeline List */}
            <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5 pb-safe">
              <ol className="relative space-y-3 border-l-2 border-slate-200 pl-4">
                {orderedHistoryCalls.map(({ log, callNumber }) => (
                  <li key={log.id} className="relative">
                    <span
                      className="absolute -left-[25px] top-3 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-[10px] font-bold text-white ring-4 ring-white"
                      aria-hidden="true"
                    >
                      {callNumber}
                    </span>
                    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-slate-900">
                            Call #{callNumber}
                          </span>
                          <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                            {log.outcome}
                          </span>
                        </div>
                        <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                          {formatDateTimeShort(log.called_at)}
                        </span>
                      </div>
                      {(activeCache?.[`note:${log.id}`] || log.note) && (
                        <p className="text-xs leading-relaxed text-slate-700 whitespace-pre-wrap">
                          {activeCache?.[`note:${log.id}`] || log.note}
                        </p>
                      )}
                      {log.transcript && (
                        <div>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTranscriptId(
                                expandedTranscriptId === log.id ? null : log.id
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            <FileText className="h-3 w-3" />
                            <span>
                              {expandedTranscriptId === log.id
                                ? "Hide AI Transcript"
                                : "View AI Transcript"}
                            </span>
                          </button>
                          {expandedTranscriptId === log.id && (
                            <p className="mt-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-600 whitespace-pre-wrap">
                              {activeCache?.[`tr:${log.id}`] || log.transcript}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
