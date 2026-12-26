import { useEffect, useState } from "react";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Edit3,
  FileText,
  Languages,
  MessageCircle,
  Mic,
  Phone,
  PhoneCall,
  Trash2,
  User,
} from "lucide-react";
import {
  deleteRecordingAudio,
  getRecordingAudioUrl,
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
  onRecordingDeleted,
  onQuickReschedule,
  onDelete,
  onCloseMobile,
}: LeadDetailProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState(WHATSAPP_TEMPLATES[0].id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<number | null>(null);
  const [deletingRecId, setDeletingRecId] = useState<number | null>(null);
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
  const displaySummary = (activeCache && activeCache.summary) || lead.summary;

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
          <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 text-sm leading-relaxed text-slate-700">
            {displaySummary || (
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

          {!lead.call_logs || lead.call_logs.length === 0 ? (
            <div className="mt-2.5 rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
              No calls logged yet. Tap <strong>Log Call</strong> or <strong>AI Voice</strong> after your outreach.
            </div>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {lead.call_logs.map((log) => (
                <li
                  key={log.id}
                  className="rounded-xl border border-slate-200 bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.02)] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-800">
                      {log.outcome}
                    </span>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {formatDateTimeShort(log.called_at)}
                    </span>
                  </div>
                  {(activeCache?.[`note:${log.id}`] || log.note) && (
                    <p className="text-xs leading-relaxed text-slate-600">
                      {activeCache?.[`note:${log.id}`] || log.note}
                    </p>
                  )}
                  {log.has_audio && log.recording_id && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-600">
                        <span>Call Recording</span>
                        <button
                          type="button"
                          disabled={deletingRecId === log.recording_id}
                          onClick={async () => {
                            if (!log.recording_id) return;
                            setDeletingRecId(log.recording_id);
                            try {
                              await deleteRecordingAudio(log.recording_id);
                              onRecordingDeleted?.();
                            } finally {
                              setDeletingRecId(null);
                            }
                          }}
                          className="text-red-600 hover:underline cursor-pointer"
                        >
                          {deletingRecId === log.recording_id ? "Deleting..." : "Delete Audio"}
                        </button>
                      </div>
                      <audio
                        controls
                        preload="none"
                        src={getRecordingAudioUrl(log.recording_id)}
                        className="h-9 w-full"
                      />
                    </div>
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
                </li>
              ))}
            </ul>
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
    </div>
  );
}
