import base64
import json
import logging
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from app.config import get_settings
from app.database import get_db, get_session_factory
from app.models import CALL_OUTCOMES, LEAD_STATUSES, AIJob, CallLog, CallRecording, Lead
from app.schemas import AIExtractionOut, AIJobCreateOut, AIJobStatusOut, LeadOut, LeadSummaryRef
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


def _run_gemini_audio_analysis(
    audio_bytes: Optional[bytes] = None,
    audio_path: Optional[Path] = None,
    mime_type: str = "audio/m4a",
    tz_offset_minutes: int = 330,
    mode: str = "recording",
    caller_phone: Optional[str] = None,
    existing_lead_name: Optional[str] = None,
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
        "Listen carefully to this entire audio (which may be in Gujarati, Hindi, English, or mixed Hinglish/Gujlish, and may be short or very long).\n"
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
        "5. summary: Concise 1-3 sentence English summary covering all key requirements, budget, and decisions discussed.\n"
        "6. call_note: Concise 1-2 sentence note for the call history log.\n"
        "7. call_outcome: Best matching outcome from the enum.\n"
        "8. status: Best matching lead status from the enum.\n"
        f"9. next_follow_up_iso: If a callback day/time was agreed (e.g. 'tomorrow 10 AM', 'kal', 'parmadivse', 'Monday'), resolve it relative to {local_now.strftime('%Y-%m-%d %H:%M')} in {tz_label} and output full ISO-8601 with offset (e.g. {local_now.strftime('%Y-%m-%d')}T10:00:00{sign}{abs(offset_hours):02d}:{offset_mins:02d}). If no follow-up date was mentioned, return empty string.\n"
        "10. transcript: Clean readable transcript or key bullet summary of what was spoken."
    )

    client = genai.Client(
        api_key=settings.gemini_api_key,
        http_options={
            "timeout": 180_000,
            "retry_options": {
                "attempts": 2,
                "initial_delay": 1.0,
                "max_delay": 3.0,
            },
        },
    )
    file_size = audio_path.stat().st_size if audio_path else len(audio_bytes or b"")

    uploaded_file = None
    try:
        if file_size > 15 * 1024 * 1024:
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
            raw_bytes = audio_bytes if audio_bytes is not None else audio_path.read_bytes()  # type: ignore[union-attr]
            b64_audio = base64.b64encode(raw_bytes).decode("utf-8")
            audio_part = {
                "type": "audio",
                "data": b64_audio,
                "mime_type": mime_type,
            }

        candidate_models = []
        for m in [
            settings.gemini_model,
            "gemini-4-hydrogen",
            "gemini-3.5-flash-lite",
            "gemini-3.1-flash-lite",
        ]:
            if m and m not in candidate_models:
                candidate_models.append(m)

        interaction = None
        last_exc: Optional[Exception] = None
        for idx, model_name in enumerate(candidate_models):
            try:
                interaction = client.interactions.create(
                    model=model_name,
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
                break
            except Exception as exc:
                last_exc = exc
                err_msg = str(exc).lower()
                is_transient = any(
                    tok in err_msg
                    for tok in ("503", "429", "500", "502", "504", "404", "unavailable", "resource_exhausted", "overloaded", "timeout")
                )
                if idx < len(candidate_models) - 1 and is_transient:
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
    db: Session,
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
) -> AIExtractionOut:
    settings = get_settings()
    cleaned_phone = phone.strip() if phone and phone.strip() else None
    phone_norm = normalize_phone(cleaned_phone) if cleaned_phone else ""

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

    raw_mime_type = _resolve_mime(original_filename, content_type)
    final_path, mime_type, resolved_filename = _transcode_file_to_mp3_if_needed(
        raw_path, workdir, original_filename, raw_mime_type
    )
    final_size = final_path.stat().st_size

    # Pass audio_bytes for small files (keeps existing unit test mocks working cleanly) and audio_path for large files
    inline_bytes = final_path.read_bytes() if final_size <= 15 * 1024 * 1024 else None

    try:
        ai_data = _run_gemini_audio_analysis(
            audio_bytes=inline_bytes,
            audio_path=None if inline_bytes is not None else final_path,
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
        status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
        reason = f"{type(exc).__name__} {status_code}".strip() if status_code else type(exc).__name__
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI audio processing failed ({reason}). Please try again.",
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
            keep_audio = (not settings.auto_delete_audio) and (final_size <= 15_000_000)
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
        with session_factory() as db:
            job = db.get(AIJob, job_id)
            if job is None:
                return
            job.status = "processing"
            job.updated_at = utc_now()
            db.commit()

            try:
                result = _process_audio_pipeline_from_file(
                    db=db,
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
                )
                job.status = "completed"
                job.result_json = result.model_dump_json()
                job.error_detail = None
                job.updated_at = utc_now()
                db.commit()
            except HTTPException as exc:
                db.rollback()
                job = db.get(AIJob, job_id)
                if job:
                    job.status = "failed"
                    job.error_detail = str(exc.detail)
                    job.updated_at = utc_now()
                    db.commit()
            except Exception as exc:
                db.rollback()
                logger.exception("Background AI job %s failed.", job_id)
                job = db.get(AIJob, job_id)
                if job:
                    job.status = "failed"
                    job.error_detail = f"Processing failed ({type(exc).__name__})."
                    job.updated_at = utc_now()
                    db.commit()
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


@router.post("/api/ai/jobs", response_model=AIJobCreateOut, status_code=status.HTTP_202_ACCEPTED)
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


@router.get("/api/ai/jobs/{job_id}", response_model=AIJobStatusOut)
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

    return AIJobStatusOut(
        job_id=job.id,
        status=job.status,
        error_detail=job.error_detail,
        result=parsed_result,
    )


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
    """Synchronous audio analysis endpoint (streams to disk cleanly and offloads blocking work)."""
    settings = get_settings()
    max_bytes = settings.max_audio_mb * 1024 * 1024
    workdir, raw_path, _ = await _stream_upload_to_workdir(audio, max_bytes)
    try:
        return await run_in_threadpool(
            _process_audio_pipeline_from_file,
            db=db,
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
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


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
