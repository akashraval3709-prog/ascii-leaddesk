import base64
import json
import logging
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unicodedata
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, selectinload

from app.auth import get_current_user
from app.config import get_settings
from app.database import get_db, get_session_factory
from app.models import CALL_OUTCOMES, LEAD_STATUSES, AIJob, CallLog, CallRecording, Lead
from app.schemas import (
    AIExtractionOut,
    AIJobCreateOut,
    AIJobStatusOut,
    AITranslateIn,
    AITranslateOut,
    LeadOut,
    LeadSummaryRef,
)
from app.utils import ensure_utc, normalize_phone, utc_now

logger = logging.getLogger("ascii_leaddesk.ai")
router = APIRouter(tags=["AI & Recordings"])

_JOB_PROGRESS_LOCK = threading.Lock()
_JOB_PROGRESS: Dict[int, Tuple[int, str]] = {}


def _set_job_progress(job_id: Optional[int], pct: int, stage: str) -> None:
    if not job_id:
        return
    with _JOB_PROGRESS_LOCK:
        if len(_JOB_PROGRESS) > 500:
            # Keep memory bounded by dropping oldest entries
            oldest = list(_JOB_PROGRESS.keys())[:250]
            for k in oldest:
                _JOB_PROGRESS.pop(k, None)
        _JOB_PROGRESS[job_id] = (max(0, min(100, int(pct))), stage)


def _get_job_progress(job_id: int, status_str: str) -> Tuple[int, str]:
    with _JOB_PROGRESS_LOCK:
        item = _JOB_PROGRESS.get(job_id)
    if item is not None:
        return item
    if status_str == "completed":
        return 100, "Completed!"
    if status_str == "failed":
        return 0, "Failed"
    if status_str == "processing":
        return 50, "AI analyzing recording..."
    return 5, "Queued on server..."

_EXT_TO_MIME = {
    ".mp3": "audio/mp3",
    ".mpeg": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/m4a",
    ".mp4": "audio/m4a",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".flac": "audio/flac",
    ".webm": "audio/webm",
    ".amr": "audio/amr",
    ".awb": "audio/amr-wb",
    ".3gp": "audio/3gpp",
}

_MIME_NORMALIZE = {
    "audio/mp4": "audio/m4a",
    "audio/x-m4a": "audio/m4a",
    "audio/x-wav": "audio/wav",
    "audio/x-aac": "audio/aac",
    "audio/vorbis": "audio/ogg",
    "video/webm": "audio/webm",
}

_TRANSCODE_EXTS = {".awb", ".amr", ".3gp"}
_TRANSCODE_MIMES = {"audio/amr", "audio/amr-wb", "audio/3gpp"}

_AI_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "is_business_call": {
            "type": "boolean",
            "description": "True if this is a business/client discussion about websites, apps, marketing, branding, pricing, proposals, or client follow-up. False if purely personal/family chat or silent audio.",
        },
        "business_name": {"type": "string"},
        "contact_person": {"type": "string"},
        "phone": {"type": "string"},
        "summary": {"type": "string"},
        "summary_gu": {"type": "string"},
        "call_note": {"type": "string"},
        "call_note_gu": {"type": "string"},
        "call_outcome": {"type": "string", "enum": list(CALL_OUTCOMES)},
        "status": {"type": "string", "enum": list(LEAD_STATUSES)},
        "next_follow_up_iso": {
            "type": "string",
            "description": "ISO-8601 datetime with timezone offset or Z if a callback date/time was discussed, else empty string.",
        },
        "transcript": {"type": "string"},
        "transcript_gu": {"type": "string"},
    },
    "required": [
        "is_business_call",
        "summary",
        "summary_gu",
        "call_note",
        "call_note_gu",
        "call_outcome",
        "status",
        "transcript",
    ],
}


def _resolve_mime(filename: Optional[str], content_type: Optional[str]) -> str:
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct in _MIME_NORMALIZE:
        return _MIME_NORMALIZE[ct]
    if ct.startswith("audio/") and ct != "audio/x-unknown":
        return ct
    ext = Path(filename or "").suffix.lower()
    return _EXT_TO_MIME.get(ext, "audio/m4a")


def _parse_iso_dt(raw: Optional[str]) -> Optional[datetime]:
    if not raw or not raw.strip():
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
        return ensure_utc(dt)
    except ValueError:
        return None


async def _stream_upload_to_workdir(upload: UploadFile, max_bytes: int) -> Tuple[Path, Path, int]:
    """Stream uploaded audio directly to a temp directory on disk in 64 KB chunks."""
    workdir = Path(tempfile.mkdtemp(prefix="leaddesk_audio_"))
    ext = Path(upload.filename or "recording.m4a").suffix.lower() or ".m4a"
    raw_path = workdir / f"raw_input{ext}"
    total = 0

    try:
        with open(raw_path, "wb") as out_f:
            while True:
                chunk = await upload.read(65_536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail=f"Audio file exceeds {max_bytes // (1024 * 1024)} MB limit.",
                    )
                out_f.write(chunk)
        if total == 0:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")
        return workdir, raw_path, total
    except Exception:
        shutil.rmtree(workdir, ignore_errors=True)
        raise


def _transcode_file_to_mp3_if_needed(
    raw_path: Path,
    workdir: Path,
    filename: Optional[str],
    mime_type: str,
) -> Tuple[Path, str, str]:
    """Convert .awb/.amr/.3gp or large audio (>10MB) into compact 24kbps mono MP3 on disk."""
    ext = Path(filename or "").suffix.lower()
    size_bytes = raw_path.stat().st_size if raw_path.exists() else 0
    needs_transcode = (
        ext in _TRANSCODE_EXTS
        or mime_type in _TRANSCODE_MIMES
        or size_bytes > 10 * 1024 * 1024
    )
    if not needs_transcode:
        return raw_path, mime_type, filename or raw_path.name

    try:
        import imageio_ffmpeg

        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        logger.warning("imageio-ffmpeg unavailable; falling back to raw audio.")
        fallback_mime = mime_type if mime_type not in _TRANSCODE_MIMES else "audio/aac"
        return raw_path, fallback_mime, filename or "recording.aac"

    out_path = workdir / "compressed.mp3"
    try:
        proc = subprocess.run(
            [
                ffmpeg_exe,
                "-y",
                "-i",
                str(raw_path),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-b:a",
                "24k",
                str(out_path),
            ],
            capture_output=True,
            timeout=300,
        )
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
            new_name = (Path(filename or "recording").stem or "recording") + ".mp3"
            return out_path, "audio/mp3", new_name

        logger.warning("ffmpeg transcode failed: %s", proc.stderr.decode(errors="ignore")[:300])
    except Exception:
        logger.exception("Unexpected error during ffmpeg audio transcode.")

    fallback_mime = mime_type if mime_type not in _TRANSCODE_MIMES else "audio/aac"
    return raw_path, fallback_mime, filename or "recording.aac"


_CHUNK_DURATION_SECONDS = 600  # 10-minute chunks for long calls
_CHUNK_THRESHOLD_SECONDS = 660  # Only split calls longer than 11 minutes

_CHUNK_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "is_business_call": {"type": "boolean"},
        "business_name": {"type": "string"},
        "contact_person": {"type": "string"},
        "phone": {"type": "string"},
        "topics": {"type": "array", "items": {"type": "string"}},
        "numbers_and_budget": {"type": "array", "items": {"type": "string"}},
        "decisions": {"type": "array", "items": {"type": "string"}},
        "action_items": {"type": "array", "items": {"type": "string"}},
        "follow_up_clues": {"type": "string"},
        "key_points": {"type": "string"},
    },
    "required": [
        "is_business_call",
        "topics",
        "numbers_and_budget",
        "decisions",
        "action_items",
        "key_points",
    ],
}


def _get_audio_duration_seconds(audio_path: Path) -> Optional[float]:
    """Read audio duration in seconds using ffmpeg stderr output."""
    try:
        import imageio_ffmpeg

        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
        proc = subprocess.run(
            [ffmpeg_exe, "-i", str(audio_path)],
            capture_output=True,
            text=True,
            timeout=30,
        )
        match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
        if match:
            hrs, mins, secs = int(match.group(1)), int(match.group(2)), float(match.group(3))
            return hrs * 3600 + mins * 60 + secs
    except Exception:
        logger.debug("Could not probe audio duration for %s", audio_path)
    return None


def _split_audio_into_chunks(
    audio_path: Path, workdir: Path, chunk_seconds: int = _CHUNK_DURATION_SECONDS
) -> List[Path]:
    """Split a long audio file into compact 10-minute mono MP3 chunks on disk."""
    try:
        import imageio_ffmpeg

        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return []

    chunk_dir = workdir / "chunks"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    pattern = str(chunk_dir / "part_%03d.mp3")
    try:
        proc = subprocess.run(
            [
                ffmpeg_exe,
                "-y",
                "-i",
                str(audio_path),
                "-f",
                "segment",
                "-segment_time",
                str(chunk_seconds),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-b:a",
                "24k",
                pattern,
            ],
            capture_output=True,
            timeout=300,
        )
        if proc.returncode != 0:
            logger.warning("ffmpeg chunk split failed: %s", proc.stderr.decode(errors="ignore")[:300])
            return []
        chunks = sorted(chunk_dir.glob("part_*.mp3"))
        return [c for c in chunks if c.exists() and c.stat().st_size > 1024]
    except Exception:
        logger.exception("Unexpected error splitting audio into chunks.")
        return []


def _format_mmss(total_seconds: int) -> str:
    mins, secs = divmod(max(0, total_seconds), 60)
    return f"{mins}:{secs:02d}"


def _run_chunked_gemini_analysis(
    chunks: List[Path],
    total_duration_seconds: int,
    tz_offset_minutes: int,
    mode: str,
    caller_phone: Optional[str],
    existing_lead_name: Optional[str],
    filename_hint: Optional[str],
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    """Analyze each 10-min audio chunk separately, then merge into one structured CRM summary."""
    from google import genai

    settings = get_settings()
    if not settings.gemini_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GEMINI_API_KEY is not configured on the backend yet.",
        )

    now_utc = utc_now()
    clamped_offset = max(-840, min(840, tz_offset_minutes))
    local_now = now_utc + timedelta(minutes=clamped_offset)
    tomorrow_dt = local_now + timedelta(days=1)
    day_after_dt = local_now + timedelta(days=2)
    next_week_dt = local_now + timedelta(days=7)
    offset_hours = clamped_offset // 60
    offset_mins = abs(clamped_offset % 60)
    sign = "+" if clamped_offset >= 0 else "-"
    tz_label = f"UTC{sign}{abs(offset_hours):02d}:{offset_mins:02d}"
    tz_iso_offset = f"{sign}{abs(offset_hours):02d}:{offset_mins:02d}"

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options={"timeout": 90_000, "retry_options": {"attempts": 1}},
    )

    chunk_models = []
    for m in ["gemini-3.5-flash-lite", "gemini-4-hydrogen", settings.gemini_model]:
        if m and m not in chunk_models:
            chunk_models.append(m)

    merge_models = []
    for m in ["gemini-4-hydrogen", "gemini-3.5-flash-lite", settings.gemini_model]:
        if m and m not in merge_models:
            merge_models.append(m)

    extracted_parts: List[Dict[str, Any]] = []
    total_chunks = len(chunks)

    for i, chunk_path in enumerate(chunks):
        start_sec = i * _CHUNK_DURATION_SECONDS
        end_sec = min(total_duration_seconds, (i + 1) * _CHUNK_DURATION_SECONDS)
        span_label = f"{_format_mmss(start_sec)} – {_format_mmss(end_sec)}"
        pct = 25 + int((i / max(1, total_chunks)) * 50)
        if progress_cb:
            progress_cb(pct, f"Analyzing part {i + 1}/{total_chunks} ({span_label})...")

        b64_audio = base64.b64encode(chunk_path.read_bytes()).decode("utf-8")
        chunk_prompt = (
            f"You are analyzing part {i + 1} of {total_chunks} (time range {span_label}) of a Gujarati/Hindi/English phone call recording for ASCII WEB STUDIO.\n"
            f"Device caller phone: {caller_phone or 'Unknown'}. Matched lead: {existing_lead_name or 'None'}. Filename hint: {filename_hint or 'None'}.\n"
            "Listen CAREFULLY to this exact segment ONLY. NEVER invent, guess, or hallucinate words or topics not clearly spoken.\n"
            "If this segment is mostly silence/noise, leave arrays empty and set key_points=''.\n"
            "Extract factual notes in concise English:\n"
            "- is_business_call: true if any business, client, project, registration, marketing, pricing, app, or team work discussion occurs.\n"
            "- topics: exact topics discussed in this segment (include specific names like LLP, Udyam, Meta Ads, QR Code, etc.).\n"
            "- numbers_and_budget: EVERY exact price, budget, fee, quantity, percentage, or duration mentioned (e.g. '₹8,000–₹15,000', '₹150–₹200/day', '₹2,000/week').\n"
            "- decisions: concrete decisions agreed upon.\n"
            "- action_items: concrete next steps / who will do what.\n"
            "- follow_up_clues: any mentioned callback day/time (e.g. 'tomorrow morning', 'kal', 'Monday') else ''.\n"
            "- key_points: clean 2-4 sentence factual English summary of this segment."
        )

        part_data: Optional[Dict[str, Any]] = None
        for idx, model_name in enumerate(chunk_models):
            try:
                interaction = client.interactions.create(
                    model=model_name,
                    input=[
                        {"type": "text", "text": chunk_prompt},
                        {"type": "audio", "data": b64_audio, "mime_type": "audio/mp3"},
                    ],
                    response_format={
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": _CHUNK_SCHEMA,
                    },
                    store=False,
                )
                part_data = json.loads((interaction.output_text or "{}").strip())
                break
            except Exception as exc:
                logger.warning("Chunk %s/%s failed on %s: %s", i + 1, total_chunks, model_name, exc)
                if idx == len(chunk_models) - 1:
                    raise

        if part_data:
            part_data["time_range"] = span_label
            extracted_parts.append(part_data)

    if progress_cb:
        progress_cb(80, "Merging all call parts into structured CRM summary...")

    merge_prompt = (
        "You are the senior CRM assistant for ASCII WEB STUDIO.\n"
        f"Current local time: {local_now.strftime('%Y-%m-%d %H:%M')} ({local_now.strftime('%A')}, {tz_label}).\n"
        f"Reference dates: Today={local_now.strftime('%Y-%m-%d')}, Tomorrow={tomorrow_dt.strftime('%Y-%m-%d')}, DayAfter={day_after_dt.strftime('%Y-%m-%d')}, NextWeek={next_week_dt.strftime('%Y-%m-%d')}.\n"
        f"Total call duration: {_format_mmss(total_duration_seconds)}. Device phone: {caller_phone or 'Unknown'}. Matched lead: {existing_lead_name or 'None'}. Filename hint: {filename_hint or 'None'}.\n"
        "Below are factual segment-by-segment notes extracted from the FULL recording:\n"
        f"{json.dumps(extracted_parts, ensure_ascii=False)}\n\n"
        "Produce ONE accurate, cleanly structured CRM record as JSON matching the schema. "
        "NEVER invent anything not present in the segment notes.\n"
        "FORMATTING RULES:\n"
        "- summary (English): Use this EXACT clean point-wise format with newlines and bullet dots '• ' (skip a section ONLY if completely empty):\n"
        "Call Type: <Client Inquiry / Internal Team Call / Follow-Up>\n\n"
        "Main Topics Discussed:\n"
        "• <Topic (mm:ss – mm:ss)>: <concise factual detail>\n\n"
        "Key Numbers / Budget:\n"
        "• <Short label>: <exact ₹ amounts, counts, budgets — never list bare numbers without context>\n\n"
        "Decisions Taken:\n"
        "• <exact decisions>\n\n"
        "Next Steps / Action Items:\n"
        "• <exact action items>\n"
        "- summary_gu (pure Gujarati, ગુજરાતી લિપિમાં): Exact same clean point-wise structure in natural, pure Gujarati. NEVER use Hindi 'કલ' — always use 'કાલે'. Keep ₹ numbers, technical names (LLP, Udyam, Meta Ads, QR Code), and time ranges intact.\n"
        "- call_note (English): Crisp 1 sentence headline of the call (e.g. 'Discussed Udyam vs LLP registration, Meta Ads budget, and QR attendance plan.').\n"
        "- call_note_gu (pure Gujarati): Crisp 1 sentence Gujarati headline.\n"
        "- transcript (English): Concise chronological breakdown by segment time ranges.\n"
        "- transcript_gu (pure Gujarati): Concise Gujarati translation of the breakdown.\n"
        f"- next_follow_up_iso: Resolve any follow_up_clues relative to {local_now.strftime('%Y-%m-%d %H:%M')} with offset {tz_iso_offset} (if 'tomorrow'/'kal' without time -> '{tomorrow_dt.strftime('%Y-%m-%d')}T10:00:00{tz_iso_offset}'). Empty string if none."
    )

    last_exc: Optional[Exception] = None
    for idx, model_name in enumerate(merge_models):
        try:
            interaction = client.interactions.create(
                model=model_name,
                input=merge_prompt,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": _AI_SCHEMA,
                },
                store=False,
            )
            raw_text = (interaction.output_text or "").strip()
            if raw_text:
                return json.loads(raw_text)
        except Exception as exc:
            last_exc = exc
            logger.warning("Merge pass failed on %s: %s", model_name, exc)
            if idx == len(merge_models) - 1:
                raise
    if last_exc:
        raise last_exc
    raise RuntimeError("Empty merge response from Gemini.")


def _extract_name_hint_from_filename(filename: Optional[str]) -> Optional[str]:
    if not filename:
        return None
    stem = Path(filename).stem
    # Strip Oppo/Samsung recording timestamp suffixes like "-2612261300" or "_20261226_1300"
    cleaned = re.sub(r"[-_\s]*\d{6,}$", "", stem).strip()
    cleaned = re.sub(r"[-_\s]+", " ", cleaned).strip()
    lower = cleaned.lower()
    if not cleaned or len(cleaned) < 2:
        return None
    if lower in {"recording", "voice note", "voice-note", "call", "audio", "qa live test", "qa test"}:
        return None
    if re.fullmatch(r"[\d\W]+", cleaned):
        return None
    return cleaned[:120]


def _run_gemini_audio_analysis(
    audio_bytes: Optional[bytes] = None,
    audio_path: Optional[Path] = None,
    mime_type: str = "audio/m4a",
    tz_offset_minutes: int = 330,
    mode: str = "recording",
    caller_phone: Optional[str] = None,
    existing_lead_name: Optional[str] = None,
    filename_hint: Optional[str] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    from google import genai

    settings = get_settings()
    if not settings.gemini_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GEMINI_API_KEY is not configured on the backend yet.",
        )

    now_utc = utc_now()
    clamped_offset = max(-840, min(840, tz_offset_minutes))
    local_now = now_utc + timedelta(minutes=clamped_offset)
    tomorrow_dt = local_now + timedelta(days=1)
    day_after_dt = local_now + timedelta(days=2)
    next_week_dt = local_now + timedelta(days=7)
    offset_hours = clamped_offset // 60
    offset_mins = abs(clamped_offset % 60)
    sign = "+" if clamped_offset >= 0 else "-"
    tz_label = f"UTC{sign}{abs(offset_hours):02d}:{offset_mins:02d}"
    tz_iso_offset = f"{sign}{abs(offset_hours):02d}:{offset_mins:02d}"

    context_lines = [
        f"Current local date and time: {local_now.strftime('%Y-%m-%d %H:%M')} ({local_now.strftime('%A')}, {tz_label}).",
        f"Reference dates: Today={local_now.strftime('%Y-%m-%d')}, Tomorrow={tomorrow_dt.strftime('%Y-%m-%d')} ({tomorrow_dt.strftime('%A')}), DayAfterTomorrow={day_after_dt.strftime('%Y-%m-%d')} ({day_after_dt.strftime('%A')}), NextWeek={next_week_dt.strftime('%Y-%m-%d')} ({next_week_dt.strftime('%A')}).",
        f"Audio source mode: {mode} ('voice_note' = user dictating a CRM note; 'recording' = actual phone call recording).",
    ]
    if caller_phone:
        context_lines.append(f"Caller phone number from device: {caller_phone}")
    if existing_lead_name:
        context_lines.append(f"Matched existing client in CRM: {existing_lead_name}")
    if filename_hint:
        context_lines.append(f"Contact/Recording filename label from phone dialer: {filename_hint}")

    prompt = (
        "You are the CRM assistant for ASCII WEB STUDIO (a web design & development agency).\n"
        "Listen carefully to this entire audio (which may be in Gujarati, Hindi, English, or mixed Hinglish/Gujlish, and may be short or very long).\n"
        + "\n".join(context_lines)
        + "\n\nCRITICAL RULE: Never invent or hallucinate names, numbers, or conversations. "
        "If the audio contains only silence, static, or unintelligible noise with no spoken words, "
        "set is_business_call=false, business_name='', contact_person='', phone='', "
        "summary='No audible speech detected.', summary_gu='કોઈ અવાજ કે વાતચીત સંભળાઈ નથી.', "
        "call_note='Silent or empty audio.', call_note_gu='ખાલી અથવા અવાજ વગરનું રેકોર્ડિંગ.', transcript='', transcript_gu=''.\n\n"
        "Extract structured CRM fields as JSON:\n"
        "1. is_business_call: Set true if it relates to web/app/digital services, client inquiry, quotation, project follow-up, testing CRM call sync, or a dictated CRM voice note. Set false only if silent or clearly casual personal/family conversation.\n"
        "2. business_name: Business, shop, or client company name mentioned (use matched existing client name if known; if no company name was spoken, use contact/caller name or phone dialer label like filename hint if available).\n"
        "3. contact_person: Person's name if mentioned or known from phone dialer label, else empty string.\n"
        "4. phone: Phone number if spoken or provided in device caller phone, else empty string.\n"
        "5. summary: Crisp, factual, STRUCTURED English CRM summary using newlines and bullet dots '• ' (NO robotic 'The caller discusses...' phrasing; keep ONLY sections that actually apply; for very short calls keep 1 bullet per section):\n"
        "Call Type: <Client Inquiry / Internal Team Call / Follow-Up>\n\n"
        "Main Topics Discussed:\n"
        "• <Topic>: <specific factual detail>\n\n"
        "Key Numbers / Budget:\n"
        "• <exact ₹ amounts, pricing, counts, or deadlines mentioned — omit section if none>\n\n"
        "Decisions Taken:\n"
        "• <concrete decisions — omit section if none>\n\n"
        "Next Steps / Action Items:\n"
        "• <exact next steps — omit section if none>\n"
        "6. summary_gu: Exact same structured point-wise format translated into natural, pure, simple Gujarati (ગુજરાતી લિપિમાં). Keep newlines, '• ' bullets, ₹ amounts, and brand/tech terms. Do NOT use robotic openings like 'કોલ કરનાર વ્યક્તિ...'. Do NOT use Hindi words like 'કલ' — always use pure Gujarati words like 'કાલે', 'પરમદિવસે', 'સાંજે', 'સવારે'.\n"
        "7. call_note: Concise 1 sentence English headline for the call history log (no robotic 'The caller...' opening).\n"
        "8. call_note_gu: Natural, pure Gujarati (ગુજરાતી લિપિમાં) 1 sentence headline for the call history log (use 'કાલે', never 'કલ').\n"
        "9. call_outcome: Best matching outcome from the enum.\n"
        "10. status: Best matching lead status from the enum.\n"
        "11. next_follow_up_iso: ALWAYS extract a callback/follow-up date if ANY future timing is mentioned — even casually (e.g. 'tomorrow', 'kal', 'kale', 'aavti kale', 'parame', 'paramdivse', 'next step tomorrow', 'Monday', 'somvare', '2 days', 'next week', 'saanje', 'savare', 'bapore', '10 vage'). "
        f"Use the reference dates above with offset {tz_iso_offset}: "
        f"if 'tomorrow'/'kal'/'kale' without time -> '{tomorrow_dt.strftime('%Y-%m-%d')}T10:00:00{tz_iso_offset}'; "
        f"if 'savare'/morning -> '11:00:00'; if 'bapore'/afternoon -> '14:00:00'; if 'saanje'/evening -> '17:00:00'; "
        f"if 'parame'/'paramdivse'/2 days -> '{day_after_dt.strftime('%Y-%m-%d')}T10:00:00{tz_iso_offset}'; "
        f"if 'next week'/'aavta athvadiye' -> '{next_week_dt.strftime('%Y-%m-%d')}T10:00:00{tz_iso_offset}'. "
        "Only return empty string if absolutely no future day, time, or next-day action was mentioned.\n"
        "12. transcript: Clean readable English transcript/key conversation points.\n"
        "13. transcript_gu: Clean readable pure Gujarati (ગુજરાતી લિપિમાં) translation of the transcript/key conversation points (use 'કાલે', never 'કલ')."
    )

    file_size = audio_path.stat().st_size if audio_path else len(audio_bytes or b"")
    per_call_timeout = 180_000 if file_size > 15 * 1024 * 1024 else 60_000

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options={
            "timeout": per_call_timeout,
            "retry_options": {
                "attempts": 1,
            },
        },
    )

    uploaded_file = None
    try:
        if file_size > 15 * 1024 * 1024:
            if progress_cb:
                progress_cb(35, f"Uploading large audio ({file_size // (1024 * 1024)} MB) to Gemini AI...")
            if audio_path is not None:
                uploaded_file = client.files.upload(
                    file=str(audio_path), config={"mime_type": mime_type}
                )
            else:
                with tempfile.NamedTemporaryFile(suffix=".mp3", delete=True) as tmp:
                    tmp.write(audio_bytes or b"")
                    tmp.flush()
                    uploaded_file = client.files.upload(
                        file=tmp.name, config={"mime_type": mime_type}
                    )
            # Wait briefly if Files API needs a moment to mark huge files ACTIVE
            for _ in range(30):
                state_obj = getattr(uploaded_file, "state", None)
                state_name = getattr(state_obj, "name", None) or str(state_obj or "")
                if not state_name or state_name.upper() == "ACTIVE":
                    break
                if state_name.upper() == "FAILED":
                    raise RuntimeError("Gemini Files API failed to process uploaded audio.")
                time.sleep(2)
                if getattr(uploaded_file, "name", None):
                    uploaded_file = client.files.get(name=uploaded_file.name)
            audio_part: Dict[str, Any] = {
                "type": "audio",
                "uri": uploaded_file.uri,
                "mime_type": uploaded_file.mime_type or mime_type,
            }
        else:
            if progress_cb:
                progress_cb(38, "Sending audio to Gemini AI...")
            raw_bytes = audio_bytes if audio_bytes is not None else audio_path.read_bytes()  # type: ignore[union-attr]
            b64_audio = base64.b64encode(raw_bytes).decode("utf-8")
            audio_part = {
                "type": "audio",
                "data": b64_audio,
                "mime_type": mime_type,
            }

        if progress_cb:
            progress_cb(55, "Gemini AI listening & extracting lead details...")

        # Prioritize low-latency models so short calls finish in ~5-15s and never wait 5+ min
        candidate_models = []
        for m in [
            "gemini-3.5-flash-lite",
            "gemini-3.1-flash-lite",
            "gemini-4-hydrogen",
            settings.gemini_model,
        ]:
            if m and m not in candidate_models:
                candidate_models.append(m)

        interaction = None
        last_exc: Optional[Exception] = None
        use_low_thinking = True
        for idx, model_name in enumerate(candidate_models):
            try:
                create_kwargs: Dict[str, Any] = {
                    "model": model_name,
                    "input": [
                        {"type": "text", "text": prompt},
                        audio_part,
                    ],
                    "response_format": {
                        "type": "text",
                        "mime_type": "application/json",
                        "schema": _AI_SCHEMA,
                    },
                    "store": False,
                }
                if use_low_thinking:
                    create_kwargs["generation_config"] = {"thinking_level": "low"}

                interaction = client.interactions.create(**create_kwargs)
                break
            except Exception as exc:
                last_exc = exc
                err_msg = str(exc).lower()
                if use_low_thinking and "thinking_level" in err_msg:
                    use_low_thinking = False
                    try:
                        create_kwargs.pop("generation_config", None)
                        interaction = client.interactions.create(**create_kwargs)
                        break
                    except Exception as retry_exc:
                        last_exc = retry_exc
                        err_msg = str(retry_exc).lower()

                is_transient = any(
                    tok in err_msg
                    for tok in ("503", "429", "500", "502", "504", "404", "unavailable", "resource_exhausted", "overloaded", "timeout")
                )
                if idx < len(candidate_models) - 1 and is_transient:
                    if progress_cb:
                        progress_cb(62, f"Model busy — switching to {candidate_models[idx + 1]}...")
                    logger.warning(
                        "Gemini model %s failed (%s); falling back to %s.",
                        model_name,
                        type(exc).__name__,
                        candidate_models[idx + 1],
                    )
                    continue
                raise

        if interaction is None and last_exc is not None:
            raise last_exc
    finally:
        if uploaded_file is not None and getattr(uploaded_file, "name", None):
            try:
                client.files.delete(name=uploaded_file.name)
            except Exception:
                pass

    raw_text = (interaction.output_text or "").strip()
    if not raw_text:
        raise RuntimeError("Empty response from Gemini API.")
    return json.loads(raw_text)


def _process_audio_pipeline_from_file(
    db: Optional[Session],
    raw_path: Path,
    workdir: Path,
    original_filename: Optional[str],
    content_type: Optional[str],
    phone: Optional[str],
    lead_id: Optional[int],
    duration_seconds: Optional[int],
    tz_offset_minutes: int,
    auto_save: bool,
    force_save: bool,
    mode: str,
    session_factory: Optional[Callable[[], Session]] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> AIExtractionOut:
    settings = get_settings()
    cleaned_phone = phone.strip() if phone and phone.strip() else None
    phone_norm = normalize_phone(cleaned_phone) if cleaned_phone else ""
    filename_hint = _extract_name_hint_from_filename(original_filename)

    def _lookup_lead(sess: Session) -> Tuple[Optional[int], Optional[str], Optional[str]]:
        row: Optional[Lead] = None
        if lead_id is not None:
            row = sess.scalars(select(Lead).where(Lead.id == lead_id)).first()
        elif phone_norm:
            row = sess.scalars(
                select(Lead)
                .where(Lead.phone_normalized == phone_norm)
                .order_by(Lead.updated_at.desc(), Lead.id.desc())
            ).first()
        elif filename_hint:
            hint_lower = filename_hint.lower()
            first_word = hint_lower.split()[0]
            all_rows = sess.scalars(select(Lead).order_by(Lead.updated_at.desc(), Lead.id.desc())).all()
            for r in all_rows:
                b_low = (r.business_name or "").lower()
                c_low = (r.contact_person or "").lower()
                if hint_lower in b_low or hint_lower in c_low or (len(first_word) >= 3 and (first_word in b_low or first_word in c_low)):
                    row = r
                    break
        return (row.id, row.business_name, row.phone) if row else (None, None, None)

    if session_factory is not None:
        with session_factory() as lookup_db:
            initial_lead_id, initial_lead_name, initial_lead_phone = _lookup_lead(lookup_db)
    elif db is not None:
        initial_lead_id, initial_lead_name, initial_lead_phone = _lookup_lead(db)
    else:
        initial_lead_id, initial_lead_name, initial_lead_phone = (None, None, None)

    effective_caller_phone = cleaned_phone or initial_lead_phone

    if progress_cb:
        progress_cb(20, "Preparing & compressing audio...")

    raw_mime_type = _resolve_mime(original_filename, content_type)
    final_path, mime_type, resolved_filename = _transcode_file_to_mp3_if_needed(
        raw_path, workdir, original_filename, raw_mime_type
    )
    final_size = final_path.stat().st_size

    # Auto-chunk long calls (>11 min) so Gemini never skips middle sections or hallucinates
    probed_duration = _get_audio_duration_seconds(final_path)
    chunks: List[Path] = []
    if probed_duration is not None and probed_duration > _CHUNK_THRESHOLD_SECONDS:
        if progress_cb:
            progress_cb(22, f"Splitting long call ({_format_mmss(int(probed_duration))}) into 10-min parts...")
        chunks = _split_audio_into_chunks(final_path, workdir, _CHUNK_DURATION_SECONDS)

    # Pass audio_bytes for small files (keeps existing unit test mocks working cleanly) and audio_path for large files
    inline_bytes = final_path.read_bytes() if (not chunks and final_size <= 15 * 1024 * 1024) else None

    try:
        if len(chunks) >= 2:
            ai_data = _run_chunked_gemini_analysis(
                chunks=chunks,
                total_duration_seconds=int(probed_duration or len(chunks) * _CHUNK_DURATION_SECONDS),
                tz_offset_minutes=tz_offset_minutes,
                mode=mode,
                caller_phone=effective_caller_phone,
                existing_lead_name=initial_lead_name,
                filename_hint=filename_hint,
                progress_cb=progress_cb,
            )
        else:
            try:
                ai_data = _run_gemini_audio_analysis(
                    audio_bytes=inline_bytes,
                    audio_path=None if inline_bytes is not None else final_path,
                    mime_type=mime_type,
                    tz_offset_minutes=tz_offset_minutes,
                    mode=mode,
                    caller_phone=effective_caller_phone,
                    existing_lead_name=initial_lead_name,
                    filename_hint=filename_hint,
                    progress_cb=progress_cb,
                )
            except TypeError:
                # Backward compatibility for unit test monkeypatches without extra kwargs
                ai_data = _run_gemini_audio_analysis(
                    audio_bytes=inline_bytes,
                    audio_path=None if inline_bytes is not None else final_path,
                    mime_type=mime_type,
                    tz_offset_minutes=tz_offset_minutes,
                    mode=mode,
                    caller_phone=effective_caller_phone,
                    existing_lead_name=initial_lead_name,
                )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Gemini audio analysis failed.")
        status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
        reason = f"{type(exc).__name__} {status_code}".strip() if status_code else type(exc).__name__
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI audio processing failed ({reason}). Please try again.",
        )

    def _s(val: Any) -> str:
        return str(val).strip() if val is not None else ""

    if progress_cb:
        progress_cb(90, "Saving lead & call analysis to database...")

    is_business = bool(ai_data.get("is_business_call", True))
    extracted_phone = _s(ai_data.get("phone")) or effective_caller_phone
    business_name = _s(ai_data.get("business_name")) or None
    contact_person = _s(ai_data.get("contact_person")) or None
    if not business_name and not initial_lead_name and filename_hint:
        business_name = filename_hint
    if not contact_person and filename_hint:
        contact_person = filename_hint

    summary = _s(ai_data.get("summary"))
    summary_gu = _s(ai_data.get("summary_gu"))
    call_note = _s(ai_data.get("call_note")) or summary
    call_note_gu = _s(ai_data.get("call_note_gu")) or summary_gu
    transcript = _s(ai_data.get("transcript")) or None
    transcript_gu = _s(ai_data.get("transcript_gu")) or None
    outcome = ai_data.get("call_outcome") if ai_data.get("call_outcome") in CALL_OUTCOMES else "Connected"
    lead_status = ai_data.get("status") if ai_data.get("status") in LEAD_STATUSES else "Follow-Up"
    next_follow_up = _parse_iso_dt(_s(ai_data.get("next_follow_up_iso")))

    if duration_seconds and duration_seconds > 0 and call_note:
        mins, secs = divmod(duration_seconds, 60)
        dur_label = f"{mins}m {secs}s" if mins else f"{secs}s"
        if dur_label not in call_note:
            call_note = f"[{dur_label}] {call_note}"

    def _persist_with_session(save_db: Session, keep_blob: bool) -> AIExtractionOut:
        matched_lead: Optional[Lead] = None
        if initial_lead_id is not None:
            matched_lead = save_db.scalars(
                select(Lead).options(selectinload(Lead.call_logs)).where(Lead.id == initial_lead_id)
            ).first()
        elif extracted_phone:
            ext_norm = normalize_phone(extracted_phone)
            if len(ext_norm) >= 7:
                matched_lead = save_db.scalars(
                    select(Lead)
                    .options(selectinload(Lead.call_logs))
                    .where(Lead.phone_normalized == ext_norm)
                    .order_by(Lead.updated_at.desc(), Lead.id.desc())
                ).first()

        recording_row: Optional[CallRecording] = None
        saved_lead_out: Optional[LeadOut] = None
        should_store_row = is_business or force_save or not auto_save
        if should_store_row:
            keep_audio = keep_blob and (not settings.auto_delete_audio) and (final_size <= 15_000_000)
            blob_bytes = (
                (inline_bytes if inline_bytes is not None else final_path.read_bytes())
                if keep_audio
                else None
            )
            recording_row = CallRecording(
                filename=resolved_filename[:255],
                mime_type=mime_type,
                size_bytes=len(blob_bytes) if blob_bytes is not None else 0,
                audio_data=blob_bytes,
                transcript=transcript,
                created_at=utc_now(),
            )
            save_db.add(recording_row)
            save_db.flush()

        if auto_save and (is_business or force_save):
            now = utc_now()
            if matched_lead is None:
                final_phone = extracted_phone or "Unknown"
                final_name = business_name or contact_person or f"Client {final_phone}"
                if len(normalize_phone(final_phone)) >= 7:
                    matched_lead = Lead(
                        business_name=final_name[:180],
                        contact_person=contact_person[:120] if contact_person else None,
                        phone=final_phone[:32],
                        phone_normalized=normalize_phone(final_phone),
                        whatsapp_number=final_phone[:32],
                        whatsapp_same_as_phone=True,
                        status=lead_status,
                        summary=summary[:2000] if summary else None,
                        next_follow_up_at=next_follow_up,
                        created_at=now,
                        updated_at=now,
                    )
                    save_db.add(matched_lead)
                    save_db.flush()
            else:
                if lead_status:
                    matched_lead.status = lead_status
                if next_follow_up is not None:
                    matched_lead.next_follow_up_at = next_follow_up
                if summary:
                    matched_lead.summary = summary[:2000]
                if contact_person and not matched_lead.contact_person:
                    matched_lead.contact_person = contact_person[:120]
                matched_lead.updated_at = now

            if matched_lead is not None:
                call_entry = CallLog(
                    lead_id=matched_lead.id,
                    called_at=now,
                    outcome=outcome,
                    note=call_note[:2000] if call_note else None,
                    created_at=now,
                )
                save_db.add(call_entry)
                save_db.flush()
                if recording_row is not None:
                    recording_row.call_log_id = call_entry.id
                    recording_row.lead_id = matched_lead.id
                save_db.commit()
                save_db.refresh(matched_lead)
                saved_lead_out = LeadOut.model_validate(matched_lead)
            else:
                save_db.commit()
        elif recording_row is not None:
            save_db.commit()
            save_db.refresh(recording_row)

        return AIExtractionOut(
            is_business_call=is_business,
            business_name=business_name or (matched_lead.business_name if matched_lead else None),
            contact_person=contact_person or (matched_lead.contact_person if matched_lead else None),
            phone=extracted_phone,
            summary=summary,
            summary_gu=summary_gu,
            call_note=call_note,
            call_note_gu=call_note_gu,
            call_outcome=outcome,  # type: ignore[arg-type]
            status=lead_status,  # type: ignore[arg-type]
            next_follow_up_at=next_follow_up,
            transcript=transcript,
            transcript_gu=transcript_gu,
            recording_id=recording_row.id if recording_row else None,
            matched_lead=LeadSummaryRef.model_validate(matched_lead) if matched_lead else None,
            saved_lead=saved_lead_out,
            skipped_reason=None if (is_business or not auto_save or force_save) else "AI classified this as a non-business/personal call.",
        )

    last_save_exc: Optional[Exception] = None
    for attempt_idx, keep_blob in enumerate((True, False)):
        try:
            if session_factory is not None:
                with session_factory() as fresh_db:
                    return _persist_with_session(fresh_db, keep_blob=keep_blob)
            if db is not None:
                return _persist_with_session(db, keep_blob=keep_blob)
        except OperationalError as exc:
            last_save_exc = exc
            logger.warning("Transient DB OperationalError on save attempt %s (keep_blob=%s): %s", attempt_idx + 1, keep_blob, exc)
            if db is not None and session_factory is None:
                db.rollback()
            continue
        except Exception as exc:
            last_save_exc = exc
            if db is not None and session_factory is None:
                db.rollback()
            logger.exception("Failed saving AI call analysis to database.")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Could not save call analysis ({type(exc).__name__}).",
            )

    logger.error("Failed saving AI call analysis after retry: %s", last_save_exc)
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail=f"Could not save call analysis ({type(last_save_exc).__name__ if last_save_exc else 'OperationalError'}).",
    )


def _run_background_job(
    job_id: int,
    raw_path: Path,
    workdir: Path,
    original_filename: Optional[str],
    content_type: Optional[str],
    phone: Optional[str],
    lead_id: Optional[int],
    duration_seconds: Optional[int],
    tz_offset_minutes: int,
    auto_save: bool,
    force_save: bool,
    mode: str,
) -> None:
    session_factory = get_session_factory()
    try:
        _set_job_progress(job_id, 10, "Starting audio processing...")
        with session_factory() as db:
            job = db.get(AIJob, job_id)
            if job is None:
                return
            job.status = "processing"
            job.updated_at = utc_now()
            db.commit()

        try:
            result = _process_audio_pipeline_from_file(
                db=None,
                raw_path=raw_path,
                workdir=workdir,
                original_filename=original_filename,
                content_type=content_type,
                phone=phone,
                lead_id=lead_id,
                duration_seconds=duration_seconds,
                tz_offset_minutes=tz_offset_minutes,
                auto_save=auto_save,
                force_save=force_save,
                mode=mode,
                session_factory=session_factory,
                progress_cb=lambda pct, stage: _set_job_progress(job_id, pct, stage),
            )
            _set_job_progress(job_id, 100, "Completed!")
            with session_factory() as db:
                job = db.get(AIJob, job_id)
                if job:
                    job.status = "completed"
                    job.result_json = result.model_dump_json()
                    job.error_detail = None
                    job.updated_at = utc_now()
                    db.commit()
        except HTTPException as exc:
            _set_job_progress(job_id, 0, "Failed")
            with session_factory() as db:
                job = db.get(AIJob, job_id)
                if job:
                    job.status = "failed"
                    job.error_detail = str(exc.detail)
                    job.updated_at = utc_now()
                    db.commit()
        except Exception as exc:
            _set_job_progress(job_id, 0, "Failed")
            logger.exception("Background AI job %s failed.", job_id)
            with session_factory() as db:
                job = db.get(AIJob, job_id)
                if job:
                    job.status = "failed"
                    job.error_detail = f"Processing failed ({type(exc).__name__})."
                    job.updated_at = utc_now()
                    db.commit()
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


@router.post("/api/ai/jobs", response_model=AIJobCreateOut, status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(get_current_user)])
async def create_ai_job(
    audio: UploadFile = File(...),
    phone: Optional[str] = Form(default=None),
    lead_id: Optional[int] = Form(default=None),
    duration_seconds: Optional[int] = Form(default=None),
    tz_offset_minutes: int = Form(default=330),
    auto_save: bool = Form(default=False),
    force_save: bool = Form(default=False),
    mode: str = Form(default="recording"),
    db: Session = Depends(get_db),
) -> AIJobCreateOut:
    """Upload audio to disk and process asynchronously to avoid HTTP timeouts on long calls."""
    settings = get_settings()
    max_bytes = settings.max_audio_mb * 1024 * 1024
    workdir, raw_path, _ = await _stream_upload_to_workdir(audio, max_bytes)

    now = utc_now()
    job = AIJob(status="queued", created_at=now, updated_at=now)
    db.add(job)
    db.commit()
    db.refresh(job)
    _set_job_progress(job.id, 5, "Queued on server...")

    worker = threading.Thread(
        target=_run_background_job,
        args=(
            job.id,
            raw_path,
            workdir,
            audio.filename,
            audio.content_type,
            phone,
            lead_id,
            duration_seconds,
            tz_offset_minutes,
            auto_save,
            force_save,
            mode,
        ),
        daemon=True,
    )
    worker.start()

    return AIJobCreateOut(job_id=job.id, status="queued")


@router.get("/api/ai/jobs/{job_id}", response_model=AIJobStatusOut, dependencies=[Depends(get_current_user)])
def get_ai_job_status(job_id: int, db: Session = Depends(get_db)) -> AIJobStatusOut:
    """Poll status and extracted result for a background AI audio job."""
    job = db.get(AIJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="AI job not found.")

    if job.status in {"queued", "processing"}:
        age = utc_now() - ensure_utc(job.updated_at or job.created_at)
        if age > timedelta(minutes=20):
            job.status = "failed"
            job.error_detail = "Job timed out on server. Please retry."
            job.updated_at = utc_now()
            db.commit()

    parsed_result: Optional[AIExtractionOut] = None
    if job.status == "completed" and job.result_json:
        parsed_result = AIExtractionOut.model_validate_json(job.result_json)

    progress_pct, stage = _get_job_progress(job.id, job.status)

    return AIJobStatusOut(
        job_id=job.id,
        status=job.status,
        progress_pct=progress_pct,
        stage=stage,
        error_detail=job.error_detail,
        result=parsed_result,
    )


@router.post("/api/ai/analyze-audio", response_model=AIExtractionOut, dependencies=[Depends(get_current_user)])
async def analyze_audio(
    audio: UploadFile = File(...),
    phone: Optional[str] = Form(default=None),
    lead_id: Optional[int] = Form(default=None),
    duration_seconds: Optional[int] = Form(default=None),
    tz_offset_minutes: int = Form(default=330),
    auto_save: bool = Form(default=False),
    force_save: bool = Form(default=False),
    mode: str = Form(default="recording"),
    db: Session = Depends(get_db),
) -> AIExtractionOut:
    """Synchronous audio analysis endpoint (streams to disk cleanly and offloads blocking work)."""
    settings = get_settings()
    max_bytes = settings.max_audio_mb * 1024 * 1024
    workdir, raw_path, _ = await _stream_upload_to_workdir(audio, max_bytes)
    try:
        return await run_in_threadpool(
            _process_audio_pipeline_from_file,
            db=None,
            raw_path=raw_path,
            workdir=workdir,
            original_filename=audio.filename,
            content_type=audio.content_type,
            phone=phone,
            lead_id=lead_id,
            duration_seconds=duration_seconds,
            tz_offset_minutes=tz_offset_minutes,
            auto_save=auto_save,
            force_save=force_save,
            mode=mode,
            session_factory=get_session_factory(),
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


@router.get("/api/recordings/stats", dependencies=[Depends(get_current_user)])
def get_recording_stats(db: Session = Depends(get_db)) -> dict:
    """Return count and total bytes of stored audio recordings."""
    count = db.scalar(
        select(func.count(CallRecording.id)).where(CallRecording.audio_data.is_not(None))
    ) or 0
    total_bytes = db.scalar(
        select(func.coalesce(func.sum(CallRecording.size_bytes), 0)).where(
            CallRecording.audio_data.is_not(None)
        )
    ) or 0
    return {"count": int(count), "total_bytes": int(total_bytes)}


@router.delete("/api/recordings", dependencies=[Depends(get_current_user)])
def purge_all_recordings(db: Session = Depends(get_db)) -> dict:
    """Clear all stored audio blobs while preserving leads, call logs, and transcripts."""
    res = db.execute(
        update(CallRecording)
        .where(CallRecording.audio_data.is_not(None))
        .values(audio_data=None, size_bytes=0)
    )
    db.commit()
    return {"purged": int(res.rowcount or 0)}


@router.get("/api/recordings/{recording_id}", dependencies=[Depends(get_current_user)])
def stream_recording(recording_id: int, db: Session = Depends(get_db)):
    """Stream stored call audio for playback during verification."""
    rec = db.get(CallRecording, recording_id)
    if rec is None or not rec.audio_data:
        raise HTTPException(status_code=404, detail="Audio recording not found or auto-deleted.")
    return StreamingResponse(
        iter([rec.audio_data]),
        media_type=rec.mime_type or "audio/m4a",
        headers={
            "Content-Disposition": f'inline; filename="{rec.filename}"',
            "Content-Length": str(len(rec.audio_data)),
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.delete("/api/recordings/{recording_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(get_current_user)])
def delete_recording_audio(recording_id: int, db: Session = Depends(get_db)) -> Response:
    """Clear stored audio bytes while keeping the call log & transcript."""
    rec = db.get(CallRecording, recording_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="Recording not found.")
    rec.audio_data = None
    rec.size_bytes = 0
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _sanitize_gujarati_unicode(text: str) -> str:
    """Clean stray combining marks, dotted circles, and invalid halant+vowel sequences."""
    if not text:
        return text
    cleaned = unicodedata.normalize("NFC", text)
    # Remove literal dotted circle placeholder & invisible BOM/ZWSP artifacts
    cleaned = cleaned.replace("\u25cc", "").replace("\ufeff", "").replace("\u200b", "")
    # Collapse repeated consecutive viramas or repeated identical Gujarati matras
    cleaned = re.sub(r"\u0acd{2,}", "\u0acd", cleaned)
    cleaned = re.sub(r"([\u0abe-\u0acd])\1+", r"\1", cleaned)
    # Remove stray virama (halant) adjacent to a Gujarati vowel sign (matra)
    cleaned = re.sub(r"\u0acd(?=[\u0abe-\u0acc])", "", cleaned)
    cleaned = re.sub(r"(?<=[\u0abe-\u0acc])\u0acd", "", cleaned)
    return cleaned


def _translate_texts_sync(texts: List[str], target_lang: str) -> List[str]:
    from google import genai

    settings = get_settings()
    if not settings.gemini_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GEMINI_API_KEY is not configured on the backend.",
        )

    # Preserve exact line breaks deterministically by translating line-by-line
    flat_lines: List[str] = []
    line_refs: List[Tuple[int, int, str]] = []  # (text_idx, line_idx, original_line)
    split_texts: List[List[str]] = []
    for t_idx, raw_text in enumerate(texts):
        lines = (raw_text or "").split("\n")
        split_texts.append([""] * len(lines))
        for l_idx, line in enumerate(lines):
            if line.strip():
                flat_lines.append(line)
                line_refs.append((t_idx, l_idx, line))
            else:
                split_texts[t_idx][l_idx] = line

    if not flat_lines:
        return texts

    lang_desc = (
        "natural, pure, simple Gujarati (ગુજરાતી લિપિમાં) using valid standard Gujarati Unicode ONLY — never mix Devanagari characters, broken matras, or stray virama (્) before vowel signs. Never use Hindi words like 'કલ'; always use pure Gujarati words like 'કાલે'. Avoid robotic openings like 'કોલ કરનાર વ્યક્તિ...'"
        if target_lang == "gu"
        else "crisp, clear, action-oriented CRM English. Avoid robotic openings like 'The caller discusses...'"
    )
    prompt = (
        f"Translate each string in the JSON array below into {lang_desc}.\n"
        "Preserve all phone numbers, currency amounts (₹/$), dates, time ranges (e.g. 0:00 – 10:00), technical/brand names (LLP, Udyam, Meta Ads, QR Code), and leading bullet characters ('• ') accurately.\n"
        "Return a JSON object with key 'translations' matching the exact same array length and order.\n\n"
        f"Input JSON array:\n{json.dumps(flat_lines, ensure_ascii=False)}"
    )
    schema = {
        "type": "object",
        "properties": {
            "translations": {
                "type": "array",
                "items": {"type": "string"},
            }
        },
        "required": ["translations"],
    }

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options={
            "timeout": 45_000,
            "retry_options": {"attempts": 1},
        },
    )

    candidate_models = []
    for m in ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen", settings.gemini_model]:
        if m and m not in candidate_models:
            candidate_models.append(m)

    use_minimal_thinking = True
    for idx, model_name in enumerate(candidate_models):
        try:
            create_kwargs: Dict[str, Any] = {
                "model": model_name,
                "input": prompt,
                "response_format": {
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": schema,
                },
                "store": False,
            }
            if use_minimal_thinking:
                create_kwargs["generation_config"] = {"thinking_level": "minimal"}

            try:
                interaction = client.interactions.create(**create_kwargs)
            except Exception as exc:
                if use_minimal_thinking and "thinking_level" in str(exc).lower():
                    use_minimal_thinking = False
                    create_kwargs.pop("generation_config", None)
                    interaction = client.interactions.create(**create_kwargs)
                else:
                    raise

            data = json.loads((interaction.output_text or "{}").strip())
            out = data.get("translations") or []
            if isinstance(out, list) and len(out) > 0:
                for i, (t_idx, l_idx, orig_line) in enumerate(line_refs):
                    translated_line = str(out[i]).strip() if i < len(out) else orig_line
                    if target_lang == "gu":
                        translated_line = _sanitize_gujarati_unicode(translated_line)
                    if orig_line.lstrip().startswith("•") and not translated_line.startswith("•"):
                        translated_line = f"• {translated_line}"
                    split_texts[t_idx][l_idx] = translated_line
                return ["\n".join(lines) for lines in split_texts]
        except Exception as exc:
            if idx < len(candidate_models) - 1:
                continue
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Translation failed ({type(exc).__name__}).",
            )
    return texts


@router.post("/api/ai/translate", response_model=AITranslateOut, dependencies=[Depends(get_current_user)])
async def translate_crm_texts(payload: AITranslateIn) -> AITranslateOut:
    """Translate CRM summaries, call notes, or transcripts between English and Gujarati."""
    translated = await run_in_threadpool(
        _translate_texts_sync, payload.texts, payload.target_lang
    )
    return AITranslateOut(target_lang=payload.target_lang, translations=translated)


_APP_VERSION_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}


@router.get("/api/app-version")
def get_latest_app_version() -> dict:
    """Return latest Android APK release metadata (cached 60s from GitHub Releases)."""
    now = time.time()
    cached = _APP_VERSION_CACHE.get("data")
    if cached is not None and (now - float(_APP_VERSION_CACHE.get("ts", 0.0))) < 60.0:
        return cached

    settings = get_settings()
    repo = settings.github_repo
    fallback = {
        "versionCode": 1,
        "versionName": "1.0.0",
        "apkUrl": f"https://github.com/{repo}/releases/download/latest/ascii-leaddesk.apk",
        "notes": "",
    }
    url = f"https://github.com/{repo}/releases/download/latest/version.json"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "ASCII-LeadDesk-API"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if isinstance(data, dict) and "versionCode" in data:
                _APP_VERSION_CACHE["ts"] = now
                _APP_VERSION_CACHE["data"] = data
                return data
    except Exception:
        pass

    return fallback


@router.get("/api/app-version/download")
def download_latest_apk():
    """Proxy-stream latest Android APK from GitHub Releases for reliable mobile downloads."""
    settings = get_settings()
    repo = settings.github_repo
    apk_url = f"https://github.com/{repo}/releases/download/latest/ascii-leaddesk.apk"
    req = urllib.request.Request(
        apk_url,
        headers={
            "User-Agent": "ASCII-LeadDesk-API/1.0",
            "Accept": "application/vnd.android.package-archive,*/*",
        },
    )
    try:
        upstream = urllib.request.urlopen(req, timeout=30)
    except Exception as exc:
        logger.warning("APK proxy fetch failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not fetch APK from GitHub Releases right now.",
        )

    headers = {
        "Content-Disposition": 'attachment; filename="ascii-leaddesk.apk"',
        "Cache-Control": "no-store",
    }
    content_length = upstream.headers.get("Content-Length")
    if content_length:
        headers["Content-Length"] = content_length

    def _iter_chunks():
        try:
            while True:
                chunk = upstream.read(65_536)
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                upstream.close()
            except Exception:
                pass

    return StreamingResponse(
        _iter_chunks(),
        media_type="application/vnd.android.package-archive",
        headers=headers,
    )
