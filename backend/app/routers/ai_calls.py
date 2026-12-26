import base64
import json
import logging
import subprocess
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from app.config import get_settings
from app.database import get_db
from app.models import CALL_OUTCOMES, LEAD_STATUSES, CallLog, CallRecording, IgnoredNumber, Lead
from app.schemas import AIExtractionOut, LeadOut, LeadSummaryRef
from app.utils import ensure_utc, normalize_phone, utc_now

logger = logging.getLogger("ascii_leaddesk.ai")
router = APIRouter(tags=["AI & Recordings"])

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

_TRANSCODE_EXTS = {".awb", ".amr", ".3gp"}
_TRANSCODE_MIMES = {"audio/amr", "audio/amr-wb", "audio/3gpp"}


def _transcode_to_mp3_if_needed(
    audio_bytes: bytes,
    filename: Optional[str],
    mime_type: str,
) -> Tuple[bytes, str, str]:
    """Convert .awb/.amr/.3gp or large audio (>10MB) into compact 24kbps mono MP3 for Gemini & playback."""
    ext = Path(filename or "").suffix.lower()
    needs_transcode = (
        ext in _TRANSCODE_EXTS
        or mime_type in _TRANSCODE_MIMES
        or len(audio_bytes) > 10 * 1024 * 1024
    )
    if not needs_transcode:
        return audio_bytes, mime_type, filename or "recording.m4a"

    try:
        import imageio_ffmpeg

        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        logger.warning("imageio-ffmpeg unavailable; falling back to raw audio.")
        fallback_mime = mime_type if mime_type not in _TRANSCODE_MIMES else "audio/aac"
        return audio_bytes, fallback_mime, filename or "recording.aac"

    in_suffix = ext if ext else ".awb"
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            in_path = Path(tmpdir) / f"input{in_suffix}"
            out_path = Path(tmpdir) / "output.mp3"
            in_path.write_bytes(audio_bytes)
            proc = subprocess.run(
                [
                    ffmpeg_exe,
                    "-y",
                    "-i",
                    str(in_path),
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-b:a",
                    "24k",
                    str(out_path),
                ],
                capture_output=True,
                timeout=120,
            )
            if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
                mp3_bytes = out_path.read_bytes()
                new_name = (Path(filename or "recording").stem or "recording") + ".mp3"
                return mp3_bytes, "audio/mp3", new_name

            logger.warning("ffmpeg transcode failed: %s", proc.stderr.decode(errors="ignore")[:300])
            fallback_mime = mime_type if mime_type not in _TRANSCODE_MIMES else "audio/aac"
            return audio_bytes, fallback_mime, filename or "recording.aac"
    except Exception:
        logger.exception("Unexpected error during ffmpeg audio transcode.")
        fallback_mime = mime_type if mime_type not in _TRANSCODE_MIMES else "audio/aac"
        return audio_bytes, fallback_mime, filename or "recording.aac"

_MIME_NORMALIZE = {
    "audio/mp4": "audio/m4a",
    "audio/x-m4a": "audio/m4a",
    "audio/x-wav": "audio/wav",
    "audio/x-aac": "audio/aac",
    "audio/vorbis": "audio/ogg",
    "video/webm": "audio/webm",
}

_AI_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "is_business_call": {
            "type": "boolean",
            "description": "True if this is a business/client discussion about websites, apps, marketing, branding, pricing, proposals, or client follow-up. False if purely personal/family chat.",
        },
        "business_name": {"type": "string"},
        "contact_person": {"type": "string"},
        "phone": {"type": "string"},
        "summary": {"type": "string"},
        "call_note": {"type": "string"},
        "call_outcome": {"type": "string", "enum": list(CALL_OUTCOMES)},
        "status": {"type": "string", "enum": list(LEAD_STATUSES)},
        "next_follow_up_iso": {
            "type": "string",
            "description": "ISO-8601 datetime with timezone offset or Z if a callback date/time was discussed, else empty string.",
        },
        "transcript": {"type": "string"},
    },
    "required": [
        "is_business_call",
        "summary",
        "call_note",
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


def _run_gemini_audio_analysis(
    audio_bytes: bytes,
    mime_type: str,
    tz_offset_minutes: int,
    mode: str,
    caller_phone: Optional[str],
    existing_lead_name: Optional[str],
) -> Dict[str, Any]:
    from google import genai  # lazy import so tests without key run cleanly

    settings = get_settings()
    if not settings.gemini_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GEMINI_API_KEY is not configured on the backend yet.",
        )

    now_utc = utc_now()
    clamped_offset = max(-840, min(840, tz_offset_minutes))
    local_now = now_utc + timedelta(minutes=clamped_offset)
    offset_hours = clamped_offset // 60
    offset_mins = abs(clamped_offset % 60)
    sign = "+" if clamped_offset >= 0 else "-"
    tz_label = f"UTC{sign}{abs(offset_hours):02d}:{offset_mins:02d}"

    context_lines = [
        f"Current local date and time: {local_now.strftime('%Y-%m-%d %H:%M')} ({local_now.strftime('%A')}, {tz_label}).",
        f"Audio source mode: {mode} ('voice_note' = user dictating a CRM note; 'recording' = actual phone call recording).",
    ]
    if caller_phone:
        context_lines.append(f"Caller phone number from device: {caller_phone}")
    if existing_lead_name:
        context_lines.append(f"Matched existing client in CRM: {existing_lead_name}")

    prompt = (
        "You are the CRM assistant for ASCII WEB STUDIO (a web design & development agency).\n"
        "Listen carefully to this audio (which may be in Gujarati, Hindi, English, or mixed Hinglish/Gujlish).\n"
        + "\n".join(context_lines)
        + "\n\nCRITICAL RULE: Never invent or hallucinate names, numbers, or conversations. "
        "If the audio contains only silence, static, or unintelligible noise with no spoken words, "
        "set is_business_call=false, business_name='', contact_person='', phone='', "
        "summary='No audible speech detected.', call_note='Silent or empty audio.', transcript=''.\n\n"
        "Extract structured CRM fields as JSON:\n"
        "1. is_business_call: Set true if it relates to web/app/digital services, client inquiry, quotation, project follow-up, or a dictated CRM voice note. Set false if silent or clearly casual personal/family conversation.\n"
        "2. business_name: Business or client company name (use matched existing client name if known, or best name mentioned; empty string if unknown).\n"
        "3. contact_person: Person's name if mentioned, else empty string.\n"
        "4. phone: Phone number if spoken, else empty string.\n"
        "5. summary: Concise 1-2 sentence English summary of requirements, budget, and status.\n"
        "6. call_note: Concise 1-sentence note for the call history log.\n"
        "7. call_outcome: Best matching outcome from the enum.\n"
        "8. status: Best matching lead status from the enum.\n"
        f"9. next_follow_up_iso: If a callback day/time was agreed (e.g. 'tomorrow 10 AM', 'kal', 'parmadivse', 'Monday'), resolve it relative to {local_now.strftime('%Y-%m-%d %H:%M')} in {tz_label} and output full ISO-8601 with offset (e.g. {local_now.strftime('%Y-%m-%d')}T10:00:00{sign}{abs(offset_hours):02d}:{offset_mins:02d}). If no follow-up date was mentioned, return empty string.\n"
        "10. transcript: Clean readable transcript or bullet summary of what was spoken."
    )

    client = genai.Client(api_key=settings.gemini_api_key)

    # Use Gemini Files API for large recordings (>15 MB), inline base64 for smaller files
    uploaded_file = None
    try:
        if len(audio_bytes) > 15 * 1024 * 1024:
            ext_map = {"audio/mp3": ".mp3", "audio/wav": ".wav", "audio/ogg": ".ogg", "audio/m4a": ".m4a"}
            suffix = ext_map.get(mime_type, ".mp3")
            with tempfile.NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
                tmp.write(audio_bytes)
                tmp.flush()
                uploaded_file = client.files.upload(file=tmp.name, config={"mime_type": mime_type})
            audio_part: Dict[str, Any] = {
                "type": "audio",
                "uri": uploaded_file.uri,
                "mime_type": uploaded_file.mime_type or mime_type,
            }
        else:
            b64_audio = base64.b64encode(audio_bytes).decode("utf-8")
            audio_part = {
                "type": "audio",
                "data": b64_audio,
                "mime_type": mime_type,
            }

        interaction = client.interactions.create(
            model=settings.gemini_model,
            input=[
                {"type": "text", "text": prompt},
                audio_part,
            ],
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": _AI_SCHEMA,
            },
            store=False,
        )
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


@router.post("/api/ai/analyze-audio", response_model=AIExtractionOut)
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
    """Analyze a call recording or voice note via Gemini AI and optionally auto-save to TiDB."""
    settings = get_settings()
    audio_bytes = await audio.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

    max_bytes = settings.max_audio_mb * 1024 * 1024
    if len(audio_bytes) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"Audio file exceeds {settings.max_audio_mb} MB limit.",
        )

    cleaned_phone = phone.strip() if phone and phone.strip() else None
    phone_norm = normalize_phone(cleaned_phone) if cleaned_phone else ""

    # Respect Ignore List if auto_save is requested from background call watcher
    if auto_save and not force_save and phone_norm:
        ignored = db.scalars(
            select(IgnoredNumber).where(IgnoredNumber.phone_normalized == phone_norm)
        ).first()
        if ignored is not None:
            return AIExtractionOut(
                is_business_call=False,
                phone=cleaned_phone,
                skipped_reason=f"Number is in Ignore List ({ignored.label or ignored.phone}).",
            )

    matched_lead: Optional[Lead] = None
    if lead_id is not None:
        matched_lead = db.scalars(
            select(Lead).options(selectinload(Lead.call_logs)).where(Lead.id == lead_id)
        ).first()
    elif phone_norm:
        matched_lead = db.scalars(
            select(Lead)
            .options(selectinload(Lead.call_logs))
            .where(Lead.phone_normalized == phone_norm)
            .order_by(Lead.updated_at.desc(), Lead.id.desc())
        ).first()

    raw_mime_type = _resolve_mime(audio.filename, audio.content_type)
    audio_bytes, mime_type, resolved_filename = _transcode_to_mp3_if_needed(
        audio_bytes, audio.filename, raw_mime_type
    )

    try:
        ai_data = _run_gemini_audio_analysis(
            audio_bytes=audio_bytes,
            mime_type=mime_type,
            tz_offset_minutes=tz_offset_minutes,
            mode=mode,
            caller_phone=cleaned_phone,
            existing_lead_name=matched_lead.business_name if matched_lead else None,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Gemini audio analysis failed.")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI audio processing failed: {type(exc).__name__}",
        )

    def _s(val: Any) -> str:
        return str(val).strip() if val is not None else ""

    is_business = bool(ai_data.get("is_business_call", True))
    extracted_phone = _s(ai_data.get("phone")) or cleaned_phone
    if not matched_lead and extracted_phone:
        ext_norm = normalize_phone(extracted_phone)
        if len(ext_norm) >= 7:
            matched_lead = db.scalars(
                select(Lead)
                .options(selectinload(Lead.call_logs))
                .where(Lead.phone_normalized == ext_norm)
                .order_by(Lead.updated_at.desc(), Lead.id.desc())
            ).first()

    business_name = _s(ai_data.get("business_name")) or None
    contact_person = _s(ai_data.get("contact_person")) or None
    summary = _s(ai_data.get("summary"))
    call_note = _s(ai_data.get("call_note")) or summary
    transcript = _s(ai_data.get("transcript")) or None
    outcome = ai_data.get("call_outcome") if ai_data.get("call_outcome") in CALL_OUTCOMES else "Connected"
    lead_status = ai_data.get("status") if ai_data.get("status") in LEAD_STATUSES else "Follow-Up"
    next_follow_up = _parse_iso_dt(_s(ai_data.get("next_follow_up_iso")))

    if duration_seconds and duration_seconds > 0 and call_note:
        mins, secs = divmod(duration_seconds, 60)
        dur_label = f"{mins}m {secs}s" if mins else f"{secs}s"
        if dur_label not in call_note:
            call_note = f"[{dur_label}] {call_note}"

    recording_row: Optional[CallRecording] = None
    saved_lead_out: Optional[LeadOut] = None

    try:
        should_store_row = is_business or force_save or not auto_save
        if should_store_row:
            # TiDB MEDIUMBLOB holds up to 16 MB; skip raw blob if recording is huge (>15 MB) while keeping transcript
            keep_audio = (not settings.auto_delete_audio) and (len(audio_bytes) <= 15_000_000)
            recording_row = CallRecording(
                filename=resolved_filename[:255],
                mime_type=mime_type,
                size_bytes=len(audio_bytes) if keep_audio else 0,
                audio_data=audio_bytes if keep_audio else None,
                transcript=transcript,
                created_at=utc_now(),
            )
            db.add(recording_row)
            db.flush()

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
                    db.add(matched_lead)
                    db.flush()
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
                db.add(call_entry)
                db.flush()
                if recording_row is not None:
                    recording_row.call_log_id = call_entry.id
                    recording_row.lead_id = matched_lead.id
                db.commit()
                db.refresh(matched_lead)
                saved_lead_out = LeadOut.model_validate(matched_lead)
            else:
                db.commit()
        elif recording_row is not None:
            db.commit()
            db.refresh(recording_row)
    except Exception as exc:
        db.rollback()
        logger.exception("Failed saving AI call analysis to database.")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Could not save call analysis ({type(exc).__name__}).",
        )

    return AIExtractionOut(
        is_business_call=is_business,
        business_name=business_name or (matched_lead.business_name if matched_lead else None),
        contact_person=contact_person or (matched_lead.contact_person if matched_lead else None),
        phone=extracted_phone,
        summary=summary,
        call_note=call_note,
        call_outcome=outcome,  # type: ignore[arg-type]
        status=lead_status,  # type: ignore[arg-type]
        next_follow_up_at=next_follow_up,
        transcript=transcript,
        recording_id=recording_row.id if recording_row else None,
        matched_lead=LeadSummaryRef.model_validate(matched_lead) if matched_lead else None,
        saved_lead=saved_lead_out,
        skipped_reason=None if (is_business or not auto_save or force_save) else "AI classified this as a non-business/personal call.",
    )


@router.get("/api/recordings/stats")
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


@router.delete("/api/recordings")
def purge_all_recordings(db: Session = Depends(get_db)) -> dict:
    """Clear all stored audio blobs while preserving leads, call logs, and transcripts."""
    res = db.execute(
        update(CallRecording)
        .where(CallRecording.audio_data.is_not(None))
        .values(audio_data=None, size_bytes=0)
    )
    db.commit()
    return {"purged": int(res.rowcount or 0)}


@router.get("/api/recordings/{recording_id}")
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


@router.delete("/api/recordings/{recording_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_recording_audio(recording_id: int, db: Session = Depends(get_db)) -> Response:
    """Clear stored audio bytes while keeping the call log & transcript."""
    rec = db.get(CallRecording, recording_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="Recording not found.")
    rec.audio_data = None
    rec.size_bytes = 0
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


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
