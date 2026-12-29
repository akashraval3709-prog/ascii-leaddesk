import {
  AIExtractionResult,
  CallLogPayload,
  IgnoredNumber,
  Lead,
  LeadPayload,
  LeadSummaryRef,
  PhoneCheckResult,
  RecordingStats,
} from "../types";

const RAW_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || "http://localhost:8000";
export const API_BASE_URL = RAW_BASE.replace(/\/+$/, "");

const CACHE_KEY = "ascii_leaddesk_leads_cache_v1";
const PENDING_QUEUE_KEY = "ascii_leaddesk_pending_queue_v1";
const DRAFT_KEY = "ascii_leaddesk_lead_draft_v1";
const DEVICE_IGNORE_KEY = "ascii_leaddesk_device_ignore_list_v1";
const AUTH_TOKEN_KEY = "ascii_leaddesk_auth_token_v1";
const AUTH_USER_KEY = "ascii_leaddesk_auth_user_v1";

export interface AuthUser {
  id: number;
  name: string;
  email: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: AuthUser;
}

let onUnauthorizedCallback: (() => void) | null = null;

export function setOnUnauthorizedHandler(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb;
}

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredAuthUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(AUTH_USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function setAuthSession(token: string, user: AuthUser): void {
  try {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  } catch {
    // ignore storage errors
  }
}

export function clearAuthSession(): void {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_USER_KEY);
  } catch {
    // ignore storage errors
  }
}

function normalizePhoneTail(raw: string): string {
  const digits = (raw || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function loadDeviceIgnoreList(): IgnoredNumber[] {
  try {
    const raw = localStorage.getItem(DEVICE_IGNORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as IgnoredNumber[]) : [];
  } catch {
    return [];
  }
}

function saveDeviceIgnoreList(items: IgnoredNumber[]): void {
  try {
    localStorage.setItem(DEVICE_IGNORE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export class DuplicatePhoneError extends Error {
  existingLeads: LeadSummaryRef[];
  constructor(message: string, existingLeads: LeadSummaryRef[]) {
    super(message);
    this.name = "DuplicatePhoneError";
    this.existingLeads = existingLeads;
  }
}

export class OfflineQueuedError extends Error {
  constructor(message = "Saved offline. Will sync automatically when reconnected.") {
    super(message);
    this.name = "OfflineQueuedError";
  }
}

type PendingMutation =
  | {
      id: string;
      type: "create";
      tempLeadId: number;
      payload: LeadPayload;
      createdAt: string;
    }
  | {
      id: string;
      type: "update";
      leadId: number;
      payload: Partial<LeadPayload>;
      createdAt: string;
    }
  | {
      id: string;
      type: "call";
      leadId: number;
      payload: CallLogPayload;
      createdAt: string;
    }
  | {
      id: string;
      type: "delete";
      leadId: number;
      createdAt: string;
    };

export function loadCachedLeads(): Lead[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Lead[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedLeads(leads: Lead[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(leads));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPendingQueue(): PendingMutation[] {
  try {
    const raw = localStorage.getItem(PENDING_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingMutation[]) : [];
  } catch {
    return [];
  }
}

function savePendingQueue(queue: PendingMutation[]): void {
  try {
    localStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore storage quota errors
  }
}

export function getPendingCount(): number {
  return loadPendingQueue().length;
}

export function loadLeadDraft(): Partial<LeadPayload> | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<LeadPayload>;
  } catch {
    return null;
  }
}

export function saveLeadDraft(draft: Partial<LeadPayload> | null): void {
  try {
    if (!draft) {
      localStorage.removeItem(DRAFT_KEY);
    } else {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    }
  } catch {
    // Ignore storage quota errors
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const authHeader: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...authHeader,
      ...(init?.headers || {}),
    },
  });

  if (response.status === 401 && !path.startsWith("/api/auth/login") && !path.startsWith("/api/auth/register")) {
    clearAuthSession();
    onUnauthorizedCallback?.();
  }

  if (response.status === 204) {
    return undefined as T;
  }

  let data: Record<string, unknown> | null = null;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 409 && data && data.code === "DUPLICATE_PHONE") {
      throw new DuplicatePhoneError(
        String(data.detail || "A lead with this phone number already exists."),
        (data.existing_leads as LeadSummaryRef[]) || []
      );
    }
    const detail = data && data.detail ? String(data.detail) : `Request failed (${response.status})`;
    throw new Error(detail);
  }

  return data as T;
}

function isNetworkFailure(err: unknown): boolean {
  if (err instanceof DuplicatePhoneError) return false;
  if (!navigator.onLine) return true;
  return err instanceof TypeError;
}

export async function fetchLeads(): Promise<{ leads: Lead[]; fromCache: boolean }> {
  try {
    const leads = await requestJson<Lead[]>("/api/leads");
    saveCachedLeads(leads);
    return { leads, fromCache: false };
  } catch (err) {
    if (isNetworkFailure(err)) {
      return { leads: loadCachedLeads(), fromCache: true };
    }
    throw err;
  }
}

export async function checkPhoneDuplicate(
  phone: string,
  excludeId?: number
): Promise<PhoneCheckResult> {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7) {
    return { exists: false, matches: [] };
  }
  const params = new URLSearchParams({ phone });
  if (excludeId) params.set("exclude_id", String(excludeId));

  try {
    return await requestJson<PhoneCheckResult>(`/api/leads/check-phone?${params.toString()}`);
  } catch {
    // Fallback to checking local cache if offline
    const tail = digits.length >= 10 ? digits.slice(-10) : digits;
    const cached = loadCachedLeads();
    const matches = cached
      .filter((l) => {
        if (excludeId && l.id === excludeId) return false;
        const lDigits = l.phone.replace(/\D/g, "");
        const lTail = lDigits.length >= 10 ? lDigits.slice(-10) : lDigits;
        return lTail === tail;
      })
      .map((l) => ({
        id: l.id,
        business_name: l.business_name,
        phone: l.phone,
        status: l.status,
      }));
    return { exists: matches.length > 0, matches };
  }
}

export async function createLead(
  payload: LeadPayload
): Promise<{ lead: Lead; queuedOffline: boolean }> {
  try {
    const lead = await requestJson<Lead>("/api/leads", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const cached = loadCachedLeads();
    saveCachedLeads([lead, ...cached.filter((l) => l.id !== lead.id)]);
    return { lead, queuedOffline: false };
  } catch (err) {
    if (!isNetworkFailure(err)) {
      throw err;
    }
    const now = new Date().toISOString();
    const tempId = -Date.now();
    const offlineLead: Lead = {
      id: tempId,
      business_name: payload.business_name,
      contact_person: payload.contact_person || null,
      phone: payload.phone,
      whatsapp_number: payload.whatsapp_same_as_phone
        ? payload.phone
        : payload.whatsapp_number || null,
      whatsapp_same_as_phone: payload.whatsapp_same_as_phone,
      status: payload.status,
      summary: payload.summary || null,
      next_follow_up_at: payload.next_follow_up_at || null,
      created_at: now,
      updated_at: now,
      call_logs: [],
      _pendingSync: true,
    };
    const queue = loadPendingQueue();
    queue.push({
      id: `create-${Date.now()}`,
      type: "create",
      tempLeadId: tempId,
      payload,
      createdAt: now,
    });
    savePendingQueue(queue);
    saveCachedLeads([offlineLead, ...loadCachedLeads()]);
    return { lead: offlineLead, queuedOffline: true };
  }
}

export async function updateLead(
  leadId: number,
  payload: Partial<LeadPayload>
): Promise<{ lead: Lead; queuedOffline: boolean }> {
  if (leadId < 0) {
    // Lead only exists in offline queue right now
    const queue = loadPendingQueue();
    const updatedQueue = queue.map((item) => {
      if (item.type === "create" && item.tempLeadId === leadId) {
        return { ...item, payload: { ...item.payload, ...payload } };
      }
      return item;
    });
    savePendingQueue(updatedQueue);
    const cached = loadCachedLeads();
    let updatedLead: Lead | null = null;
    const nextCached = cached.map((l) => {
      if (l.id !== leadId) return l;
      updatedLead = {
        ...l,
        ...payload,
        whatsapp_number:
          payload.whatsapp_same_as_phone ?? l.whatsapp_same_as_phone
            ? payload.phone ?? l.phone
            : payload.whatsapp_number !== undefined
            ? payload.whatsapp_number
            : l.whatsapp_number,
        updated_at: new Date().toISOString(),
        _pendingSync: true,
      } as Lead;
      return updatedLead;
    });
    saveCachedLeads(nextCached);
    if (!updatedLead) throw new Error("Lead not found in local cache.");
    return { lead: updatedLead, queuedOffline: true };
  }

  try {
    const lead = await requestJson<Lead>(`/api/leads/${leadId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    const cached = loadCachedLeads();
    saveCachedLeads(cached.map((l) => (l.id === lead.id ? lead : l)));
    return { lead, queuedOffline: false };
  } catch (err) {
    if (!isNetworkFailure(err)) {
      throw err;
    }
    const now = new Date().toISOString();
    const queue = loadPendingQueue();
    queue.push({
      id: `update-${leadId}-${Date.now()}`,
      type: "update",
      leadId,
      payload,
      createdAt: now,
    });
    savePendingQueue(queue);

    let updatedLead: Lead | null = null;
    const nextCached = loadCachedLeads().map((l) => {
      if (l.id !== leadId) return l;
      updatedLead = {
        ...l,
        ...payload,
        updated_at: now,
        _pendingSync: true,
      } as Lead;
      return updatedLead;
    });
    saveCachedLeads(nextCached);
    if (!updatedLead) throw err;
    return { lead: updatedLead, queuedOffline: true };
  }
}

export async function logLeadCall(
  leadId: number,
  payload: CallLogPayload
): Promise<{ lead: Lead; queuedOffline: boolean }> {
  try {
    const resp = await requestJson<{ call_log: unknown; lead: Lead }>(`/api/leads/${leadId}/calls`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const cached = loadCachedLeads();
    saveCachedLeads(cached.map((l) => (l.id === resp.lead.id ? resp.lead : l)));
    return { lead: resp.lead, queuedOffline: false };
  } catch (err) {
    if (!isNetworkFailure(err)) {
      throw err;
    }
    const now = payload.called_at || new Date().toISOString();
    const queue = loadPendingQueue();
    queue.push({
      id: `call-${leadId}-${Date.now()}`,
      type: "call",
      leadId,
      payload: { ...payload, called_at: now },
      createdAt: now,
    });
    savePendingQueue(queue);

    let updatedLead: Lead | null = null;
    const nextCached = loadCachedLeads().map((l) => {
      if (l.id !== leadId) return l;
      const newCall = {
        id: -Date.now(),
        lead_id: leadId,
        called_at: now,
        outcome: payload.outcome,
        note: payload.note || null,
        created_at: now,
      };
      updatedLead = {
        ...l,
        status: payload.status ?? l.status,
        next_follow_up_at: payload.clear_follow_up
          ? null
          : payload.next_follow_up_at !== undefined
          ? payload.next_follow_up_at
          : l.next_follow_up_at,
        summary: payload.summary !== undefined ? payload.summary : l.summary,
        updated_at: now,
        call_logs: [newCall, ...(l.call_logs || [])],
        _pendingSync: true,
      };
      return updatedLead;
    });
    saveCachedLeads(nextCached);
    if (!updatedLead) throw err;
    return { lead: updatedLead, queuedOffline: true };
  }
}

export async function deleteLead(leadId: number): Promise<{ queuedOffline: boolean }> {
  if (leadId < 0) {
    const queue = loadPendingQueue().filter(
      (item) =>
        !(item.type === "create" && item.tempLeadId === leadId) &&
        !(item.type === "call" && item.leadId === leadId)
    );
    savePendingQueue(queue);
    saveCachedLeads(loadCachedLeads().filter((l) => l.id !== leadId));
    return { queuedOffline: true };
  }

  try {
    await requestJson<void>(`/api/leads/${leadId}`, { method: "DELETE" });
    saveCachedLeads(loadCachedLeads().filter((l) => l.id !== leadId));
    return { queuedOffline: false };
  } catch (err) {
    if (!isNetworkFailure(err)) {
      throw err;
    }
    const queue = loadPendingQueue();
    queue.push({
      id: `delete-${leadId}-${Date.now()}`,
      type: "delete",
      leadId,
      createdAt: new Date().toISOString(),
    });
    savePendingQueue(queue);
    saveCachedLeads(loadCachedLeads().filter((l) => l.id !== leadId));
    return { queuedOffline: true };
  }
}

export async function syncPendingMutations(): Promise<{ synced: number; remaining: number }> {
  const queue = loadPendingQueue();
  if (queue.length === 0) return { synced: 0, remaining: 0 };

  const tempIdMap = new Map<number, number>();
  const remaining: PendingMutation[] = [];
  let synced = 0;

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    try {
      if (item.type === "create") {
        const created = await requestJson<Lead>("/api/leads", {
          method: "POST",
          body: JSON.stringify({ ...item.payload, allow_duplicate: true }),
        });
        tempIdMap.set(item.tempLeadId, created.id);
        synced++;
      } else if (item.type === "update") {
        const targetId = tempIdMap.get(item.leadId) ?? item.leadId;
        await requestJson<Lead>(`/api/leads/${targetId}`, {
          method: "PATCH",
          body: JSON.stringify(item.payload),
        });
        synced++;
      } else if (item.type === "call") {
        const targetId = tempIdMap.get(item.leadId) ?? item.leadId;
        await requestJson(`/api/leads/${targetId}/calls`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
        synced++;
      } else if (item.type === "delete") {
        const targetId = tempIdMap.get(item.leadId) ?? item.leadId;
        await requestJson(`/api/leads/${targetId}`, { method: "DELETE" });
        synced++;
      }
    } catch (err) {
      if (isNetworkFailure(err)) {
        remaining.push(...queue.slice(i));
        break;
      }
      // Drop unrecoverable 4xx conflict/not-found mutations so queue doesn't block forever
    }
  }

  savePendingQueue(remaining);
  return { synced, remaining: remaining.length };
}

export function getBackendCsvExportUrl(statusFilter?: string, search?: string): string {
  const params = new URLSearchParams();
  if (statusFilter && statusFilter !== "All") params.set("status", statusFilter);
  if (search && search.trim()) params.set("search", search.trim());
  const qs = params.toString();
  return `${API_BASE_URL}/api/leads/export${qs ? `?${qs}` : ""}`;
}

export function getRecordingAudioUrl(recordingId: number): string {
  return `${API_BASE_URL}/api/recordings/${recordingId}`;
}

export async function fetchIgnoreList(): Promise<IgnoredNumber[]> {
  return loadDeviceIgnoreList();
}

export async function mergeNativeIgnoreList(
  nativeItems: { phone: string; phone_normalized: string; label?: string | null }[]
): Promise<IgnoredNumber[]> {
  const current = loadDeviceIgnoreList();
  const seen = new Set(current.map((i) => i.phone_normalized));
  let changed = false;
  const now = new Date().toISOString();
  let nextId = current.reduce((m, i) => Math.max(m, i.id), 0) + 1;

  for (const n of nativeItems) {
    const norm = n.phone_normalized || normalizePhoneTail(n.phone);
    if (norm.length < 7 || seen.has(norm)) continue;
    seen.add(norm);
    current.unshift({
      id: nextId++,
      phone: n.phone || norm,
      phone_normalized: norm,
      label: n.label || null,
      source: "notification",
      created_at: now,
    });
    changed = true;
  }
  if (changed) saveDeviceIgnoreList(current);
  return current;
}

export async function addIgnoredNumber(
  phone: string,
  label?: string | null,
  source: "contacts_import" | "manual" | "notification" = "manual"
): Promise<IgnoredNumber> {
  const norm = normalizePhoneTail(phone);
  if (norm.length < 7) {
    throw new Error("Phone number must contain at least 7 digits.");
  }
  const list = loadDeviceIgnoreList();
  const existing = list.find((i) => i.phone_normalized === norm);
  if (existing) {
    if (label && !existing.label) {
      existing.label = label;
      saveDeviceIgnoreList(list);
    }
    return existing;
  }
  const nextId = list.reduce((m, i) => Math.max(m, i.id), 0) + 1;
  const created: IgnoredNumber = {
    id: nextId,
    phone: phone.trim(),
    phone_normalized: norm,
    label: label?.trim() || null,
    source,
    created_at: new Date().toISOString(),
  };
  saveDeviceIgnoreList([created, ...list]);
  return created;
}

export async function bulkImportIgnoredNumbers(
  items: { phone: string; label?: string | null; source?: "contacts_import" | "manual" | "notification" }[]
): Promise<{ added: number; total: number }> {
  const list = loadDeviceIgnoreList();
  const seen = new Set(list.map((i) => i.phone_normalized));
  let nextId = list.reduce((m, i) => Math.max(m, i.id), 0) + 1;
  const now = new Date().toISOString();
  let added = 0;

  for (const item of items) {
    const norm = normalizePhoneTail(item.phone);
    if (norm.length < 7 || seen.has(norm)) continue;
    seen.add(norm);
    list.push({
      id: nextId++,
      phone: item.phone.trim(),
      phone_normalized: norm,
      label: item.label?.trim() || null,
      source: item.source || "contacts_import",
      created_at: now,
    });
    added++;
  }
  if (added > 0) saveDeviceIgnoreList(list);
  return { added, total: list.length };
}

export async function removeIgnoredNumber(id: number): Promise<void> {
  const next = loadDeviceIgnoreList().filter((i) => i.id !== id);
  saveDeviceIgnoreList(next);
}

export async function analyzeAudioWithAI(params: {
  audio: Blob;
  filename: string;
  phone?: string | null;
  leadId?: number | null;
  durationSeconds?: number | null;
  mode?: "recording" | "voice_note";
  autoSave?: boolean;
  onProgress?: (statusText: string, percent?: number) => void;
}): Promise<AIExtractionResult> {
  const form = new FormData();
  form.append("audio", params.audio, params.filename);
  if (params.phone) form.append("phone", params.phone);
  if (params.leadId) form.append("lead_id", String(params.leadId));
  if (params.durationSeconds) form.append("duration_seconds", String(params.durationSeconds));
  form.append("mode", params.mode || "recording");
  form.append("auto_save", params.autoSave ? "true" : "false");
  form.append("tz_offset_minutes", String(-new Date().getTimezoneOffset()));

  params.onProgress?.("Uploading recording...", 3);

  const startData = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE_URL}/api/ai/jobs`);
    const token = getAuthToken();
    if (token) {
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    }
    xhr.timeout = 180_000;

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const upPct = Math.max(2, Math.min(20, Math.round((ev.loaded / ev.total) * 20)));
        const loadedMb = (ev.loaded / (1024 * 1024)).toFixed(1);
        const totalMb = (ev.total / (1024 * 1024)).toFixed(1);
        params.onProgress?.(
          ev.total > 300_000 ? `Uploading audio (${loadedMb}/${totalMb} MB)...` : "Uploading audio...",
          upPct
        );
      }
    };

    xhr.onload = () => {
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(xhr.responseText || "{}") as Record<string, unknown>;
      } catch {
        parsed = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && parsed) {
        resolve(parsed);
      } else {
        const detail =
          parsed && parsed.detail ? String(parsed.detail) : `AI upload failed (${xhr.status})`;
        reject(new Error(detail));
      }
    };

    xhr.onerror = () => reject(new Error("Network error while uploading audio. Please retry."));
    xhr.ontimeout = () => reject(new Error("Upload timed out. Check connection and retry."));
    xhr.send(form);
  });

  const jobId = Number(startData?.job_id);
  if (!jobId) {
    throw new Error("Invalid AI job response.");
  }

  params.onProgress?.("Preparing & compressing audio...", 22);
  const maxAttempts = 450; // up to ~11 minutes (450 * 1.5s)
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const token = getAuthToken();
    const pollResp = await fetch(`${API_BASE_URL}/api/ai/jobs/${jobId}`, {
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (pollResp.status === 401) {
      clearAuthSession();
      onUnauthorizedCallback?.();
      throw new Error("Session expired. Please log in again.");
    }
    if (!pollResp.ok) {
      if (pollResp.status >= 500) continue; // tolerate transient gateway blips while Render wakes
      throw new Error(`Failed checking AI job (${pollResp.status})`);
    }
    const job = (await pollResp.json()) as {
      status: string;
      progress_pct?: number;
      stage?: string | null;
      error_detail?: string | null;
      result?: AIExtractionResult | null;
    };
    const pct =
      typeof job.progress_pct === "number" && job.progress_pct > 0
        ? Math.max(22, Math.min(99, job.progress_pct))
        : 40;
    if (job.stage) {
      params.onProgress?.(job.stage, pct);
    }
    if (job.status === "completed" && job.result) {
      params.onProgress?.("Completed!", 100);
      return job.result;
    }
    if (job.status === "failed") {
      throw new Error(job.error_detail || "AI audio analysis failed.");
    }
  }

  throw new Error("AI processing timed out. Please try again.");
}

export async function fetchRecordingStats(): Promise<RecordingStats> {
  return requestJson<RecordingStats>("/api/recordings/stats");
}

export async function deleteRecordingAudio(recordingId: number): Promise<void> {
  return requestJson<void>(`/api/recordings/${recordingId}`, { method: "DELETE" });
}

export async function purgeAllRecordings(): Promise<{ purged: number }> {
  return requestJson<{ purged: number }>("/api/recordings", { method: "DELETE" });
}

export interface LatestAppVersionInfo {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  notes?: string;
}

export async function fetchLatestAppVersion(): Promise<LatestAppVersionInfo> {
  return requestJson<LatestAppVersionInfo>("/api/app-version");
}

const LANG_PREF_KEY = "ascii_leaddesk_summary_lang";

export function getPreferredSummaryLang(): "en" | "gu" {
  try {
    return localStorage.getItem(LANG_PREF_KEY) === "gu" ? "gu" : "en";
  } catch {
    return "en";
  }
}

export function setPreferredSummaryLang(lang: "en" | "gu"): void {
  try {
    localStorage.setItem(LANG_PREF_KEY, lang);
  } catch {
    // ignore
  }
}

export async function translateTexts(
  texts: string[],
  targetLang: "en" | "gu"
): Promise<string[]> {
  if (texts.length === 0) return [];
  const res = await requestJson<{ target_lang: "en" | "gu"; translations: string[] }>(
    "/api/ai/translate",
    {
      method: "POST",
      body: JSON.stringify({ texts, target_lang: targetLang }),
    }
  );
  return res.translations || texts;
}

export async function registerUser(
  name: string,
  email: string,
  password: string
): Promise<AuthResponse> {
  const res = await requestJson<AuthResponse>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name, email, password }),
  });
  setAuthSession(res.access_token, res.user);
  return res;
}

export async function loginUser(email: string, password: string): Promise<AuthResponse> {
  const res = await requestJson<AuthResponse>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  setAuthSession(res.access_token, res.user);
  return res;
}

export async function fetchCurrentUser(): Promise<AuthUser> {
  return requestJson<AuthUser>("/api/auth/me");
}

export async function requestPasswordResetOtp(
  email: string
): Promise<{ sent: boolean; message: string }> {
  return requestJson<{ sent: boolean; message: string }>("/api/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function resetPasswordWithOtp(
  email: string,
  otp: string,
  newPassword: string
): Promise<{ reset: boolean; message: string }> {
  return requestJson<{ reset: boolean; message: string }>("/api/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ email, otp, new_password: newPassword }),
  });
}
