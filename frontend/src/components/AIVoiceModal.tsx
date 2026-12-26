import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  FileAudio,
  Languages,
  Mic,
  RefreshCw,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { analyzeAudioWithAI } from "../api/client";
import {
  isAndroidNativeApp,
  listRecentPhoneRecordings,
  processPhoneRecordingBackground,
  readPhoneRecordingAsBlob,
  RecentRecordingItem,
} from "../native/callWatcher";
import {
  AIExtractionResult,
  CALL_OUTCOMES,
  CallLogPayload,
  CallOutcome,
  LEAD_STATUSES,
  Lead,
  LeadPayload,
  LeadStatus,
} from "../types";
import {
  fromLocalDateTimeInputValue,
  QUICK_FOLLOW_UP_CHIPS,
  toLocalDateTimeInputValue,
} from "../utils/dates";

interface AIVoiceModalProps {
  isOpen: boolean;
  targetLead?: Lead | null;
  allLeads?: Lead[];
  initialPhone?: string | null;
  initialMode?: "voice_note" | "recording";
  initialFilePath?: string | null;
  onClose: () => void;
  onSaveExtracted: (params: {
    matchedLeadId?: number | null;
    leadPayload: LeadPayload;
    callPayload: CallLogPayload;
  }) => Promise<void>;
}

export function AIVoiceModal({
  isOpen,
  targetLead,
  allLeads = [],
  initialPhone,
  initialMode = "voice_note",
  initialFilePath = null,
  onClose,
  onSaveExtracted,
}: AIVoiceModalProps) {
  const [mode, setMode] = useState<"voice_note" | "recording">(initialMode);
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioFilename, setAudioFilename] = useState<string>("voice-note.webm");

  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeStatus, setAnalyzeStatus] = useState("Gemini AI Reading Audio...");
  const [analyzePercent, setAnalyzePercent] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<AIExtractionResult | null>(null);
  const [manualFallbackOpen, setManualFallbackOpen] = useState(false);
  const [filenameMatchedLead, setFilenameMatchedLead] = useState<Lead | null>(null);
  const [summaryLang, setSummaryLang] = useState<"en" | "gu">("en");
  const [textEditedByUser, setTextEditedByUser] = useState(false);

  const isAndroid = isAndroidNativeApp();
  const [recentRecordings, setRecentRecordings] = useState<RecentRecordingItem[]>([]);
  const [loadingRecs, setLoadingRecs] = useState(false);
  const [bgStartedMsg, setBgStartedMsg] = useState<string | null>(null);

  // Editable preview fields
  const [businessName, setBusinessName] = useState("");
  const [contactPerson, setContactPerson] = useState("");
  const [phone, setPhone] = useState("");
  const [status, setStatus] = useState<LeadStatus>("Follow-Up");
  const [outcome, setOutcome] = useState<CallOutcome>("Connected");
  const [summary, setSummary] = useState("");
  const [callNote, setCallNote] = useState("");
  const [nextFollowUpLocal, setNextFollowUpLocal] = useState("");
  const [transcript, setTranscript] = useState("");

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen) {
      stopMediaStreams();
      return;
    }
    setMode(initialFilePath ? "recording" : initialMode);
    setError(null);
    setExtracted(null);
    setManualFallbackOpen(false);
    setFilenameMatchedLead(null);
    setBgStartedMsg(null);
    setAudioBlob(null);
    setRecordSeconds(0);
    setIsRecording(false);
    setSummaryLang("en");
    setTextEditedByUser(false);
    setBusinessName(targetLead?.business_name || "");
    setContactPerson(targetLead?.contact_person || "");
    setPhone(targetLead?.phone || initialPhone || "");
    setStatus(targetLead?.status || "Follow-Up");
    setOutcome("Connected");
    setSummary(targetLead?.summary || "");
    setCallNote("");
    setNextFollowUpLocal(toLocalDateTimeInputValue(targetLead?.next_follow_up_at));
    setTranscript("");

    if (isAndroid) {
      refreshRecentRecordings();
    }
    if (initialFilePath && isAndroid) {
      loadNativeRecording(initialFilePath, initialPhone || "");
    }
  }, [isOpen, targetLead, initialPhone, initialMode, initialFilePath, isAndroid]);

  async function refreshRecentRecordings() {
    if (!isAndroid) return;
    setLoadingRecs(true);
    try {
      const items = await listRecentPhoneRecordings(20);
      setRecentRecordings(items);
    } finally {
      setLoadingRecs(false);
    }
  }

  function isLikelyTimestampDigits(raw: string): boolean {
    const digits = raw.replace(/\D/g, "");
    return /^2[4-9](0[1-9]|1[0-2])[0-3]\d[0-2]\d[0-5]\d$/.test(digits);
  }

  function extractNameHintFromFilename(filename: string): string {
    const noExt = filename.replace(/\.[^.]+$/, "");
    const noTs = noExt.replace(/[-_\s]*\d{6,}$/, "").trim();
    const cleaned = noTs.replace(/[-_\s]+/g, " ").trim();
    const lower = cleaned.toLowerCase();
    if (!cleaned || cleaned.length < 2) return "";
    if (["recording", "voice note", "voice-note", "call", "audio"].includes(lower)) return "";
    if (/^[\d\W]+$/.test(cleaned)) return "";
    return cleaned;
  }

  function normalizePhoneLast10(raw?: string | null): string {
    const d = (raw || "").replace(/\D/g, "");
    return d.length > 10 ? d.slice(-10) : d;
  }

  function findLeadByPhone(raw?: string | null): Lead | null {
    const target = normalizePhoneLast10(raw);
    if (target.length < 7) return null;
    return allLeads.find((l) => normalizePhoneLast10(l.phone) === target) || null;
  }

  function matchLeadByFilename(filename: string): { lead: Lead | null; nameHint: string } {
    const hint = extractNameHintFromFilename(filename);
    if (!hint || targetLead) return { lead: targetLead || null, nameHint: hint };
    const low = hint.toLowerCase();
    const firstWord = low.split(/\s+/)[0] || "";
    const match =
      allLeads.find((l) => {
        const b = (l.business_name || "").toLowerCase();
        const c = (l.contact_person || "").toLowerCase();
        return (
          b.includes(low) ||
          c.includes(low) ||
          (firstWord.length >= 3 && (b.includes(firstWord) || c.includes(firstWord)))
        );
      }) || null;
    return { lead: match, nameHint: hint };
  }

  async function loadNativeRecording(path: string, guessedPhone: string, autoRun = false) {
    setError(null);
    setBgStartedMsg(null);
    setExtracted(null);
    setManualFallbackOpen(false);

    const filenameFromPath = path.split(/[\\/]/).pop() || path;
    const { lead: fnLead, nameHint } = matchLeadByFilename(filenameFromPath);
    setFilenameMatchedLead(fnLead);

    const cleanGuessed = guessedPhone && !isLikelyTimestampDigits(guessedPhone) ? guessedPhone : "";
    const resolvedPhone = fnLead?.phone || cleanGuessed || phone || "";
    if (resolvedPhone) setPhone(resolvedPhone);
    if (fnLead) {
      setBusinessName(fnLead.business_name);
      if (fnLead.contact_person) setContactPerson(fnLead.contact_person);
    } else if (nameHint && !businessName) {
      setBusinessName(nameHint);
      setContactPerson((prev) => prev || nameHint);
    }

    try {
      const loaded = await readPhoneRecordingAsBlob(path);
      if ("largeFile" in loaded) {
        const started = await processPhoneRecordingBackground({
          path,
          phone: resolvedPhone,
        });
        if (started) {
          setBgStartedMsg(
            `Large recording (${(loaded.sizeBytes / (1024 * 1024)).toFixed(1)} MB) started uploading in the background notification. LeadDesk will save it automatically when Gemini finishes.`
          );
        }
        return;
      }
      setAudioBlob(loaded.blob);
      setAudioFilename(loaded.name);
      if (autoRun) {
        await runAnalyzeOnBlob(loaded.blob, loaded.name, resolvedPhone || null, fnLead, nameHint);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load phone recording.");
    }
  }

  function stopMediaStreams() {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }

  if (!isOpen) return null;

  async function startMicRecording() {
    setError(null);
    setExtracted(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Microphone recording is not supported in this browser. Try Upload Recording.");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const mime = recorder.mimeType || "audio/webm";
        const ext = mime.includes("mp4") || mime.includes("m4a") ? "m4a" : "webm";
        const blob = new Blob(chunksRef.current, { type: mime });
        setAudioBlob(blob);
        setAudioFilename(`voice-note.${ext}`);
        setIsRecording(false);
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);
      setRecordSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setError("Microphone permission denied or unavailable.");
    }
  }

  function stopMicRecording() {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
  }

  function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setExtracted(null);
    setAudioBlob(file);
    setAudioFilename(file.name);
    const { lead: fnLead, nameHint } = matchLeadByFilename(file.name);
    setFilenameMatchedLead(fnLead);
    if (fnLead) {
      if (!phone) setPhone(fnLead.phone);
      if (!businessName) setBusinessName(fnLead.business_name);
      if (!contactPerson && fnLead.contact_person) setContactPerson(fnLead.contact_person);
    } else if (nameHint) {
      if (!businessName) setBusinessName(nameHint);
      if (!contactPerson) setContactPerson(nameHint);
    }
  }

  function applyLanguageToFields(res: AIExtractionResult, lang: "en" | "gu") {
    if (lang === "gu") {
      setSummary(res.summary_gu || res.summary || "");
      setCallNote(res.call_note_gu || res.summary_gu || res.call_note || res.summary || "");
      setTranscript(res.transcript_gu || res.transcript || "");
    } else {
      setSummary(res.summary || "");
      setCallNote(res.call_note || res.summary || "");
      setTranscript(res.transcript || "");
    }
  }

  async function runAnalyzeOnBlob(
    blobToUse: Blob,
    nameToUse: string,
    phoneOverride?: string | null,
    matchedOverride?: Lead | null,
    nameHintOverride?: string
  ) {
    setError(null);
    setBgStartedMsg(null);
    setAnalyzing(true);
    setAnalyzeStatus("Uploading recording...");
    setAnalyzePercent(3);
    setElapsedSeconds(0);

    const ticker = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
      // Smoothly advance indicator between backend stages up to 88% so UI always looks alive
      setAnalyzePercent((prev) => {
        if (prev < 20 || prev >= 88) return prev;
        return prev + 1;
      });
    }, 1000);

    const effectiveLead = targetLead || matchedOverride || filenameMatchedLead;
    const effectiveNameHint = nameHintOverride || extractNameHintFromFilename(nameToUse);

    try {
      const res = await analyzeAudioWithAI({
        audio: blobToUse,
        filename: nameToUse,
        phone: effectiveLead?.phone || phoneOverride || phone || initialPhone || null,
        leadId: effectiveLead?.id || null,
        durationSeconds: recordSeconds || null,
        mode,
        autoSave: false,
        onProgress: (txt, pct) => {
          setAnalyzeStatus(txt);
          if (typeof pct === "number") {
            setAnalyzePercent((prev) => (pct >= prev || pct === 100 ? pct : prev));
          }
        },
      });
      setAnalyzePercent(100);
      setExtracted(res);
      setManualFallbackOpen(false);
      setBusinessName(
        res.business_name || effectiveLead?.business_name || effectiveNameHint || ""
      );
      setContactPerson(
        res.contact_person || effectiveLead?.contact_person || effectiveNameHint || ""
      );
      setPhone(
        res.phone || effectiveLead?.phone || phoneOverride || initialPhone || phone || ""
      );
      setStatus(res.status || "Follow-Up");
      setOutcome(res.call_outcome || "Connected");
      setNextFollowUpLocal(toLocalDateTimeInputValue(res.next_follow_up_at));
      setTextEditedByUser(false);
      setSummaryLang("en");
      applyLanguageToFields(res, "en");
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI analysis failed.");
    } finally {
      window.clearInterval(ticker);
      setAnalyzing(false);
    }
  }

  async function handleAnalyze() {
    if (!audioBlob) {
      setError("Please record a voice note or select an audio file first.");
      return;
    }
    await runAnalyzeOnBlob(audioBlob, audioFilename);
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const resolvedPhone = phone.trim();
    if (!businessName.trim()) {
      setError("Business Name is required.");
      return;
    }
    if (resolvedPhone.replace(/\D/g, "").length < 7) {
      setError("Phone number (at least 7 digits) is required.");
      return;
    }

    setSaving(true);
    try {
      const phoneMatch = findLeadByPhone(resolvedPhone);
      const matchedId =
        targetLead?.id ||
        extracted?.matched_lead?.id ||
        filenameMatchedLead?.id ||
        phoneMatch?.id ||
        null;

      // Keep canonical DB storage in English when saving directly from AI extraction
      // (unless the user manually edited the text fields). Users can toggle EN / ગુજ anytime.
      const useCanonicalEnglish = Boolean(extracted) && !textEditedByUser;
      const savedSummary = useCanonicalEnglish
        ? (extracted?.summary || summary).trim()
        : summary.trim();
      const savedCallNote = useCanonicalEnglish
        ? (extracted?.call_note || extracted?.summary || callNote || summary).trim()
        : callNote.trim() || summary.trim();

      await onSaveExtracted({
        matchedLeadId: matchedId,
        leadPayload: {
          business_name: businessName.trim(),
          contact_person: contactPerson.trim() || null,
          phone: resolvedPhone,
          whatsapp_same_as_phone: true,
          whatsapp_number: resolvedPhone,
          status,
          summary: savedSummary || null,
          next_follow_up_at: fromLocalDateTimeInputValue(nextFollowUpLocal),
          allow_duplicate: false,
        },
        callPayload: {
          outcome,
          note: savedCallNote || null,
          status,
          next_follow_up_at: fromLocalDateTimeInputValue(nextFollowUpLocal),
          clear_follow_up: !nextFollowUpLocal,
          summary: savedSummary || null,
          recording_id: extracted?.recording_id || null,
        },
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save lead.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center p-0 sm:p-4">
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl sm:border sm:border-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-slate-900">
                AI Voice & Call Recorder Log
              </h2>
              <p className="truncate text-xs text-slate-500">
                {targetLead
                  ? `Updating ${targetLead.business_name}`
                  : "Speak or upload call recording — AI fills everything"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI modal"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          {/* Mode Tabs */}
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode("voice_note");
                setAudioBlob(null);
                setExtracted(null);
              }}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                mode === "voice_note"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Mic className="h-3.5 w-3.5" />
              <span>10s Voice Note</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("recording");
                setAudioBlob(null);
                setExtracted(null);
              }}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                mode === "recording"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <FileAudio className="h-3.5 w-3.5" />
              <span>Upload Call Recording</span>
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2 text-xs text-red-700">
              <div className="font-medium">{error}</div>
              <div className="flex flex-wrap gap-2">
                {audioBlob && !analyzing && (
                  <button
                    type="button"
                    onClick={handleAnalyze}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-red-700 px-3 text-[11px] font-semibold text-white hover:bg-red-800 cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Retry AI</span>
                  </button>
                )}
                {!extracted && !manualFallbackOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      const { lead: fnLead, nameHint } = matchLeadByFilename(audioFilename);
                      const fallbackLead = targetLead || fnLead || findLeadByPhone(phone || initialPhone);
                      if (fallbackLead) {
                        setFilenameMatchedLead(fallbackLead);
                        setBusinessName((prev) => prev || fallbackLead.business_name);
                        setContactPerson((prev) => prev || fallbackLead.contact_person || "");
                        setPhone((prev) => prev || fallbackLead.phone);
                      } else {
                        if (nameHint) {
                          setBusinessName((prev) => prev || nameHint);
                          setContactPerson((prev) => prev || nameHint);
                        }
                        if (initialPhone && !isLikelyTimestampDigits(initialPhone)) {
                          setPhone((prev) => prev || initialPhone);
                        }
                      }
                      setManualFallbackOpen(true);
                      if (!callNote && audioFilename) {
                        setCallNote(`Call recording: ${audioFilename}`);
                      }
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 bg-white px-3 text-[11px] font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
                  >
                    <span>Fill &amp; Save Manually</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {bgStartedMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-medium text-emerald-800">
              {bgStartedMsg}
            </div>
          )}

          {/* Audio Input Area */}
          {mode === "voice_note" ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-center space-y-3">
              <p className="text-xs text-slate-600">
                Speak in Gujarati, Hindi, or English — e.g.{" "}
                <em>
                  &ldquo;SmileCraft Dental, 9825011223, ₹18k clinic website quote sent, callback Thursday 10 AM.&rdquo;
                </em>
              </p>

              {!isRecording ? (
                <button
                  type="button"
                  onClick={startMicRecording}
                  className="inline-flex h-12 items-center gap-2 rounded-full bg-slate-900 px-6 text-sm font-medium text-white shadow-xs hover:bg-slate-800 cursor-pointer"
                >
                  <Mic className="h-4 w-4" />
                  <span>{audioBlob ? "Re-record Voice Note" : "Tap to Speak"}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopMicRecording}
                  className="inline-flex h-12 items-center gap-2 rounded-full bg-red-600 px-6 text-sm font-medium text-white shadow-xs hover:bg-red-700 cursor-pointer"
                >
                  <Square className="h-4 w-4 fill-current" />
                  <span className="tabular-nums">Stop Recording ({recordSeconds}s)</span>
                </button>
              )}

              {audioBlob && !isRecording && (
                <div className="text-xs font-medium text-emerald-700">
                  Audio captured ({Math.max(1, Math.round(audioBlob.size / 1024))} KB) — ready to analyze!
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <label className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center hover:border-slate-400 cursor-pointer">
                <Upload className="h-6 w-6 text-slate-500" />
                <span className="mt-2 text-xs font-semibold text-slate-800">
                  {audioBlob
                    ? `${audioFilename} (${Math.max(1, Math.round(audioBlob.size / 1024))} KB)`
                    : "Browse & Pick Any Recording (.awb, .m4a, .mp3, .aac, .ogg, .wav)"}
                </span>
                <span className="mt-0.5 text-[11px] text-slate-500">
                  Backup for missed or failed calls (up to 100 MB, any duration)
                </span>
                <input
                  type="file"
                  accept="audio/*,.awb,.amr,.3gp,.m4a,.mp3,.wav,.aac,.ogg,.webm"
                  onChange={handleFileSelected}
                  className="hidden"
                />
              </label>

              {isAndroid && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Recent Phone Recordings ({recentRecordings.length})
                    </span>
                    <button
                      type="button"
                      disabled={loadingRecs}
                      onClick={refreshRecentRecordings}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingRecs ? "animate-spin" : ""}`} />
                      <span>Refresh</span>
                    </button>
                  </div>

                  {recentRecordings.length === 0 ? (
                    <p className="text-[11px] text-slate-500">
                      {loadingRecs
                        ? "Scanning phone recordings..."
                        : "No recordings detected yet. Ensure All Files permission & Recording Folder are set in App Sync, or tap Browse above."}
                    </p>
                  ) : (
                    <ul className="max-h-48 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                      {recentRecordings.map((rec) => {
                        const kb = Math.max(1, Math.round(rec.sizeBytes / 1024));
                        const sizeLabel =
                          kb >= 1024 ? `${(rec.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : `${kb} KB`;
                        const dtLabel = new Date(rec.lastModifiedMs).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        });
                        return (
                          <li
                            key={rec.path}
                            className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-slate-800">{rec.name}</div>
                              <div className="truncate text-[11px] text-slate-500">
                                {sizeLabel} · {dtLabel}
                                {rec.guessedPhone && !isLikelyTimestampDigits(rec.guessedPhone)
                                  ? ` · ${rec.guessedPhone}`
                                  : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={analyzing}
                              onClick={() => loadNativeRecording(rec.path, rec.guessedPhone, true)}
                              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                            >
                              <Sparkles className="h-3 w-3" />
                              <span>Process</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Live Green % Progress Bar while Uploading / Analyzing */}
          {analyzing && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                <span className="truncate text-emerald-900">{analyzeStatus}</span>
                <span className="shrink-0 text-emerald-700 tabular-nums">
                  {analyzePercent}% · {Math.floor(elapsedSeconds / 60)}:
                  {String(elapsedSeconds % 60).padStart(2, "0")}
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-emerald-100">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-300 ease-out"
                  style={{ width: `${Math.max(4, Math.min(100, analyzePercent))}%` }}
                />
              </div>
              <p className="text-[11px] text-emerald-800/80">
                Converting &amp; analyzing with Gemini AI — please keep this open a few seconds.
              </p>
            </div>
          )}

          {/* Analyze CTA */}
          {audioBlob && !isRecording && !extracted && !manualFallbackOpen && (
            <button
              type="button"
              disabled={analyzing}
              onClick={handleAnalyze}
              className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-white disabled:opacity-75 cursor-pointer ${
                analyzing ? "bg-emerald-600" : "bg-slate-900 hover:bg-slate-800"
              }`}
            >
              <Sparkles className="h-4 w-4" />
              <span>
                {analyzing ? `${analyzeStatus} (${analyzePercent}%)` : "Analyze with AI & Auto-Fill"}
              </span>
            </button>
          )}

          {/* Extracted Preview Form (also shown for Manual Backup Save) */}
          {(extracted || manualFallbackOpen) && (
            <form id="ai-save-form" onSubmit={handleSaveForm} className="space-y-3.5 border-t border-slate-200 pt-4">
              {extracted && !extracted.is_business_call && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <span>
                    AI thinks this sounds like a personal/casual call. You can close this or edit & save anyway.
                  </span>
                </div>
              )}

              {(() => {
                const liveMatch =
                  targetLead ||
                  extracted?.matched_lead ||
                  filenameMatchedLead ||
                  findLeadByPhone(phone);
                if (!liveMatch) return null;
                return (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                    Matched existing lead: <strong>{liveMatch.business_name}</strong> — will add to
                    its Call History (no duplicate)!
                  </div>
                );
              })()}

              {extracted && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                    <Languages className="h-3.5 w-3.5 text-slate-500" />
                    <span>Summary Language</span>
                  </div>
                  <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSummaryLang("en");
                        applyLanguageToFields(extracted, "en");
                      }}
                      className={`rounded px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                        summaryLang === "en"
                          ? "bg-slate-900 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSummaryLang("gu");
                        applyLanguageToFields(extracted, "gu");
                      }}
                      className={`rounded px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                        summaryLang === "gu"
                          ? "bg-slate-900 text-white"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      ગુજરાતી
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Business Name *</label>
                  <input
                    type="text"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Phone *</label>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Contact Person</label>
                  <input
                    type="text"
                    value={contactPerson}
                    onChange={(e) => setContactPerson(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Call Outcome</label>
                  <select
                    value={outcome}
                    onChange={(e) => setOutcome(e.target.value as CallOutcome)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    {CALL_OUTCOMES.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Lead Status</label>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {LEAD_STATUSES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStatus(s)}
                      className={`h-8 rounded-md border px-2.5 text-xs font-medium cursor-pointer ${
                        status === s
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-slate-700">Next Follow-Up</label>
                  {nextFollowUpLocal && (
                    <button
                      type="button"
                      onClick={() => setNextFollowUpLocal("")}
                      className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  type="datetime-local"
                  value={nextFollowUpLocal}
                  onChange={(e) => setNextFollowUpLocal(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                />
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {QUICK_FOLLOW_UP_CHIPS.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() =>
                        setNextFollowUpLocal(toLocalDateTimeInputValue(chip.getDate().toISOString()))
                      }
                      className="h-7 rounded border border-slate-200 bg-slate-50 px-2 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Summary</label>
                  <textarea
                    rows={2}
                    value={summary}
                    onChange={(e) => {
                      setSummary(e.target.value);
                      setTextEditedByUser(true);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Call History Note</label>
                <input
                  type="text"
                  value={callNote}
                  onChange={(e) => {
                    setCallNote(e.target.value);
                    setTextEditedByUser(true);
                  }}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              {transcript && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600">
                  <div className="font-semibold text-slate-700 mb-1">AI Transcript:</div>
                  <p className="whitespace-pre-wrap leading-relaxed">{transcript}</p>
                </div>
              )}
            </form>
          )}
        </div>

        {(extracted || manualFallbackOpen) && (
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
              form="ai-save-form"
              disabled={saving}
              className="h-11 flex-1 sm:flex-none rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {saving ? "Saving..." : "Save to LeadDesk"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
