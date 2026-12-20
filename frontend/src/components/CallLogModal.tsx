import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import {
  CALL_OUTCOMES,
  CallLogPayload,
  CallOutcome,
  LEAD_STATUSES,
  Lead,
  LeadStatus,
} from "../types";
import {
  fromLocalDateTimeInputValue,
  QUICK_FOLLOW_UP_CHIPS,
  toLocalDateTimeInputValue,
} from "../utils/dates";

interface CallLogModalProps {
  lead: Lead | null;
  onClose: () => void;
  onSubmit: (leadId: number, payload: CallLogPayload) => Promise<void>;
}

export function CallLogModal({ lead, onClose, onSubmit }: CallLogModalProps) {
  const [outcome, setOutcome] = useState<CallOutcome>("Connected");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<LeadStatus>("Follow-Up");
  const [nextFollowUpLocal, setNextFollowUpLocal] = useState("");
  const [clearFollowUp, setClearFollowUp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!lead) return;
    setOutcome("Connected");
    setNote("");
    setStatus(lead.status === "New" ? "Follow-Up" : lead.status);
    setNextFollowUpLocal(toLocalDateTimeInputValue(lead.next_follow_up_at));
    setClearFollowUp(false);
    setError(null);
  }, [lead]);

  if (!lead) return null;

  function handleOutcomeSelect(val: CallOutcome) {
    setOutcome(val);
    if (val === "Converted") {
      setStatus("Converted");
      setClearFollowUp(true);
      setNextFollowUpLocal("");
    } else if (val === "Not Interested") {
      setStatus("Not Interested");
      setClearFollowUp(true);
      setNextFollowUpLocal("");
    } else if (val === "No Answer" || val === "Busy / Callback") {
      setStatus("Follow-Up");
      setClearFollowUp(false);
    } else if (val === "Meeting Booked") {
      setStatus("Interested");
      setClearFollowUp(false);
    }
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!lead) return;
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(lead.id, {
        outcome,
        note: note.trim() || null,
        status,
        clear_follow_up: clearFollowUp,
        next_follow_up_at: clearFollowUp ? null : fromLocalDateTimeInputValue(nextFollowUpLocal),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save call log.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center p-0 sm:p-4">
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[90vh] w-full max-w-md flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl sm:border sm:border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-slate-900">
              Log Call · {lead.business_name}
            </h2>
            <p className="text-xs text-slate-500 tabular-nums">{lead.phone}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700">Call Outcome</label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {CALL_OUTCOMES.map((item) => {
                  const active = outcome === item;
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => handleOutcomeSelect(item)}
                      className={`h-9 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
                        active
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Short Call Note</label>
              <textarea
                rows={3}
                autoFocus
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="What happened on this call? Next step?"
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Update Lead Status</label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {LEAD_STATUSES.map((s) => {
                  const active = status === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStatus(s)}
                      className={`h-8 rounded-md border px-2.5 text-xs font-medium transition cursor-pointer ${
                        active
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">
                  Schedule Next Follow-Up
                </label>
                {nextFollowUpLocal && (
                  <button
                    type="button"
                    onClick={() => {
                      setNextFollowUpLocal("");
                      setClearFollowUp(true);
                    }}
                    className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <input
                type="datetime-local"
                value={nextFollowUpLocal}
                onChange={(e) => {
                  setNextFollowUpLocal(e.target.value);
                  setClearFollowUp(!e.target.value);
                }}
                className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {QUICK_FOLLOW_UP_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => {
                      setClearFollowUp(false);
                      setNextFollowUpLocal(
                        toLocalDateTimeInputValue(chip.getDate().toISOString())
                      );
                    }}
                    className="h-8 rounded-md border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/80 px-4 py-3 sm:px-5 pb-safe">
            <button
              type="button"
              onClick={onClose}
              className="h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-11 flex-1 sm:flex-none rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "Saving..." : "Save Call Log"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
