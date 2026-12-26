export type LeadStatus =
  | "New"
  | "Interested"
  | "Follow-Up"
  | "Not Interested"
  | "Converted";

export type CallOutcome =
  | "Connected"
  | "No Answer"
  | "Busy / Callback"
  | "Voicemail"
  | "WhatsApp Sent"
  | "Meeting Booked"
  | "Not Interested"
  | "Converted";

export type NavTab = "today" | "all" | "pipeline" | "archive" | "app" | "export";

export interface CallLog {
  id: number;
  lead_id: number;
  called_at: string;
  outcome: CallOutcome | string;
  note: string | null;
  created_at: string;
  recording_id?: number | null;
  has_audio?: boolean;
  transcript?: string | null;
}

export interface Lead {
  id: number;
  business_name: string;
  contact_person: string | null;
  phone: string;
  whatsapp_number: string | null;
  whatsapp_same_as_phone: boolean;
  status: LeadStatus;
  summary: string | null;
  next_follow_up_at: string | null;
  created_at: string;
  updated_at: string;
  call_logs: CallLog[];
  duplicate_warning?: string | null;
  /** Client-only flag when created/modified offline and awaiting sync */
  _pendingSync?: boolean;
}

export interface LeadPayload {
  business_name: string;
  contact_person?: string | null;
  phone: string;
  whatsapp_number?: string | null;
  whatsapp_same_as_phone: boolean;
  status: LeadStatus;
  summary?: string | null;
  next_follow_up_at?: string | null;
  allow_duplicate?: boolean;
}

export interface CallLogPayload {
  outcome: CallOutcome;
  note?: string | null;
  called_at?: string;
  status?: LeadStatus;
  next_follow_up_at?: string | null;
  clear_follow_up?: boolean;
  summary?: string | null;
  recording_id?: number | null;
}

export interface IgnoredNumber {
  id: number;
  phone: string;
  phone_normalized: string;
  label: string | null;
  source: "contacts_import" | "manual" | "notification" | string;
  created_at: string;
}

export interface AIExtractionResult {
  is_business_call: boolean;
  business_name: string | null;
  contact_person: string | null;
  phone: string | null;
  summary: string;
  summary_gu?: string;
  call_note: string;
  call_note_gu?: string;
  call_outcome: CallOutcome;
  status: LeadStatus;
  next_follow_up_at: string | null;
  transcript: string | null;
  transcript_gu?: string | null;
  recording_id: number | null;
  matched_lead: LeadSummaryRef | null;
  saved_lead: Lead | null;
  skipped_reason: string | null;
}

export interface RecordingStats {
  count: number;
  total_bytes: number;
}

export interface LeadSummaryRef {
  id: number;
  business_name: string;
  phone: string;
  status: string;
}

export interface PhoneCheckResult {
  exists: boolean;
  matches: LeadSummaryRef[];
}

export const LEAD_STATUSES: LeadStatus[] = [
  "New",
  "Interested",
  "Follow-Up",
  "Converted",
  "Not Interested",
];

export const CALL_OUTCOMES: CallOutcome[] = [
  "Connected",
  "No Answer",
  "Busy / Callback",
  "WhatsApp Sent",
  "Meeting Booked",
  "Voicemail",
  "Converted",
  "Not Interested",
];
