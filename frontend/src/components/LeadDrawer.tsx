import React, { useEffect, useState } from "react";
import { AlertTriangle, RotateCcw, X } from "lucide-react";
import {
  checkPhoneDuplicate,
  DuplicatePhoneError,
  loadLeadDraft,
  saveLeadDraft,
} from "../api/client";
import { LEAD_STATUSES, Lead, LeadPayload, LeadStatus, LeadSummaryRef } from "../types";
import {
  fromLocalDateTimeInputValue,
  QUICK_FOLLOW_UP_CHIPS,
  toLocalDateTimeInputValue,
} from "../utils/dates";

interface LeadDrawerProps {
  isOpen: boolean;
  editingLead: Lead | null;
  onClose: () => void;
  onSave: (payload: LeadPayload, editingLeadId?: number) => Promise<void>;
  onSelectExistingLead: (leadId: number) => void;
}

export function LeadDrawer({
  isOpen,
  editingLead,
  onClose,
  onSave,
  onSelectExistingLead,
}: LeadDrawerProps) {
  const [businessName, setBusinessName] = useState("");
  const [contactPerson, setContactPerson] = useState("");
  const [phone, setPhone] = useState("");
  const [whatsappSame, setWhatsappSame] = useState(true);
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [status, setStatus] = useState<LeadStatus>("New");
  const [summary, setSummary] = useState("");
  const [nextFollowUpLocal, setNextFollowUpLocal] = useState("");
  const [allowDuplicate, setAllowDuplicate] = useState(false);

  const [duplicateMatches, setDuplicateMatches] = useState<LeadSummaryRef[]>([]);
  const [draftRestored, setDraftRestored] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Populate form when opening
  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setAllowDuplicate(false);
    setDuplicateMatches([]);

    if (editingLead) {
      setDraftRestored(false);
      setBusinessName(editingLead.business_name);
      setContactPerson(editingLead.contact_person || "");
      setPhone(editingLead.phone);
      setWhatsappSame(editingLead.whatsapp_same_as_phone);
      setWhatsappNumber(editingLead.whatsapp_number || "");
      setStatus(editingLead.status);
      setSummary(editingLead.summary || "");
      setNextFollowUpLocal(toLocalDateTimeInputValue(editingLead.next_follow_up_at));
    } else {
      const draft = loadLeadDraft();
      if (draft && (draft.business_name || draft.phone || draft.summary)) {
        setDraftRestored(true);
        setBusinessName(draft.business_name || "");
        setContactPerson(draft.contact_person || "");
        setPhone(draft.phone || "");
        setWhatsappSame(draft.whatsapp_same_as_phone ?? true);
        setWhatsappNumber(draft.whatsapp_number || "");
        setStatus((draft.status as LeadStatus) || "New");
        setSummary(draft.summary || "");
        setNextFollowUpLocal(toLocalDateTimeInputValue(draft.next_follow_up_at));
      } else {
        setDraftRestored(false);
        setBusinessName("");
        setContactPerson("");
        setPhone("");
        setWhatsappSame(true);
        setWhatsappNumber("");
        setStatus("New");
        setSummary("");
        setNextFollowUpLocal("");
      }
    }
  }, [isOpen, editingLead]);

  // Save draft automatically when adding a new lead
  useEffect(() => {
    if (!isOpen || editingLead) return;
    const hasContent =
      businessName.trim() || contactPerson.trim() || phone.trim() || summary.trim() || nextFollowUpLocal;
    if (!hasContent) {
      saveLeadDraft(null);
      return;
    }
    saveLeadDraft({
      business_name: businessName,
      contact_person: contactPerson,
      phone,
      whatsapp_same_as_phone: whatsappSame,
      whatsapp_number: whatsappNumber,
      status,
      summary,
      next_follow_up_at: fromLocalDateTimeInputValue(nextFollowUpLocal),
    });
  }, [
    isOpen,
    editingLead,
    businessName,
    contactPerson,
    phone,
    whatsappSame,
    whatsappNumber,
    status,
    summary,
    nextFollowUpLocal,
  ]);

  // Live debounced duplicate phone warning check
  useEffect(() => {
    if (!isOpen) return;
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 7) {
      setDuplicateMatches([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      const result = await checkPhoneDuplicate(phone, editingLead?.id);
      setDuplicateMatches(result.matches);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [isOpen, phone, editingLead?.id]);

  if (!isOpen) return null;

  function clearDraft() {
    saveLeadDraft(null);
    setDraftRestored(false);
    setBusinessName("");
    setContactPerson("");
    setPhone("");
    setWhatsappSame(true);
    setWhatsappNumber("");
    setStatus("New");
    setSummary("");
    setNextFollowUpLocal("");
    setDuplicateMatches([]);
    setAllowDuplicate(false);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!businessName.trim()) {
      setError("Business Name is required.");
      return;
    }
    if (phone.replace(/\D/g, "").length < 7) {
      setError("Please enter a valid phone number (at least 7 digits).");
      return;
    }
    if (!whatsappSame && whatsappNumber.trim() && whatsappNumber.replace(/\D/g, "").length < 7) {
      setError("WhatsApp number must contain at least 7 digits.");
      return;
    }

    const payload: LeadPayload = {
      business_name: businessName.trim(),
      contact_person: contactPerson.trim() || null,
      phone: phone.trim(),
      whatsapp_same_as_phone: whatsappSame,
      whatsapp_number: whatsappSame ? phone.trim() : whatsappNumber.trim() || null,
      status,
      summary: summary.trim() || null,
      next_follow_up_at: fromLocalDateTimeInputValue(nextFollowUpLocal),
      allow_duplicate: allowDuplicate,
    };

    setSubmitting(true);
    try {
      await onSave(payload, editingLead?.id);
      if (!editingLead) {
        saveLeadDraft(null);
      }
      onClose();
    } catch (err) {
      if (err instanceof DuplicatePhoneError) {
        setDuplicateMatches(err.existingLeads);
        setError("This phone number is already saved. Tap 'Save Anyway' below or open the existing lead.");
      } else {
        setError(err instanceof Error ? err.message : "Failed to save lead.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-stretch sm:justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Bottom sheet on mobile, right slide-over drawer on desktop */}
      <div className="relative z-10 flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white shadow-xl sm:h-full sm:max-h-none sm:max-w-lg sm:rounded-none sm:border-l sm:border-slate-200">
        {/* Mobile drag handle */}
        <div className="flex justify-center pt-2.5 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-slate-300" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5 sm:px-6">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {editingLead ? "Edit Lead" : "Quick Add Lead"}
            </h2>
            <p className="text-xs text-slate-500">
              {editingLead ? "Update client details & next follow-up" : "Capture client details in under 20 seconds"}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {!editingLead && draftRestored && (
              <button
                type="button"
                onClick={clearDraft}
                title="Discard saved draft"
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Clear</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
            {draftRestored && !editingLead && (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800">
                Unsaved draft restored automatically.
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Business Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                autoFocus={!editingLead}
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="e.g. SmileCraft Dental Studio"
                className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Phone Number <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98250 11223"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 tabular-nums placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Contact Person <span className="text-slate-400">(optional)</span>
                </label>
                <input
                  type="text"
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="e.g. Dr. Aarav Mehta"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            {/* Duplicate phone warning */}
            {duplicateMatches.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div className="flex-1 space-y-2">
                    <p className="font-semibold">
                      Duplicate phone number detected ({duplicateMatches.length} match
                      {duplicateMatches.length > 1 ? "es" : ""}):
                    </p>
                    <ul className="space-y-1">
                      {duplicateMatches.map((m) => (
                        <li
                          key={m.id}
                          className="flex items-center justify-between gap-2 rounded-md bg-white/80 px-2.5 py-1.5 border border-amber-200"
                        >
                          <span className="truncate font-medium">
                            {m.business_name} · <span className="text-slate-500">{m.status}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onSelectExistingLead(m.id);
                            }}
                            className="shrink-0 font-semibold text-slate-900 underline cursor-pointer"
                          >
                            Open
                          </button>
                        </li>
                      ))}
                    </ul>
                    <label className="flex items-center gap-2 pt-1 font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowDuplicate}
                        onChange={(e) => setAllowDuplicate(e.target.checked)}
                        className="h-4 w-4 rounded border-amber-400 text-slate-900"
                      />
                      <span>Save anyway as a separate lead</span>
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* WhatsApp Toggle */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-slate-800">
                    WhatsApp same as Phone
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Enable to use primary number for wa.me quick messages
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={whatsappSame}
                  onChange={(e) => setWhatsappSame(e.target.checked)}
                  className="h-5 w-5 rounded border-slate-300 text-slate-900"
                />
              </label>

              {!whatsappSame && (
                <div className="mt-3">
                  <label className="block text-xs font-medium text-slate-700">
                    WhatsApp Number
                  </label>
                  <input
                    type="tel"
                    value={whatsappNumber}
                    onChange={(e) => setWhatsappNumber(e.target.value)}
                    placeholder="+91 98250 11223"
                    className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              )}
            </div>

            {/* Status selector pills */}
            <div>
              <label className="block text-xs font-medium text-slate-700">Status</label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {LEAD_STATUSES.map((s) => {
                  const active = status === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStatus(s)}
                      className={`h-9 rounded-lg border px-3 text-xs font-medium transition cursor-pointer ${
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

            {/* Next Follow-Up Date & Time + Quick Chips */}
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">
                  Next Follow-Up Date & Time
                </label>
                {nextFollowUpLocal && (
                  <button
                    type="button"
                    onClick={() => setNextFollowUpLocal("")}
                    className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <input
                type="datetime-local"
                value={nextFollowUpLocal}
                onChange={(e) => setNextFollowUpLocal(e.target.value)}
                className="mt-1.5 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {QUICK_FOLLOW_UP_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() =>
                      setNextFollowUpLocal(toLocalDateTimeInputValue(chip.getDate().toISOString()))
                    }
                    className="h-8 rounded-md border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Conversation Summary */}
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Short Conversation Summary
              </label>
              <textarea
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Website requirements, budget discussed, key decision maker notes..."
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Sticky footer */}
          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50/80 px-4 py-3 sm:px-6 pb-safe">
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
              className="h-11 flex-1 sm:flex-none rounded-lg bg-slate-900 px-5 text-sm font-medium text-white shadow-xs hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "Saving..." : editingLead ? "Save Changes" : "Save Lead"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
