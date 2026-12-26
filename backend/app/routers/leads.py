import csv
import io
from datetime import timedelta
from typing import Iterator, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import CallLog, CallRecording, Lead
from app.schemas import (
    CallLogCreate,
    CallLogOut,
    CallLogResponse,
    LeadCreate,
    LeadOut,
    LeadStatusLiteral,
    LeadSummaryRef,
    LeadUpdate,
    PhoneCheckResponse,
)
from app.utils import ensure_utc, normalize_phone, sanitize_csv_cell, utc_now

router = APIRouter(prefix="/api/leads", tags=["Leads"])


def _find_phone_matches(
    db: Session,
    phone_normalized: str,
    exclude_lead_id: Optional[int] = None,
) -> List[Lead]:
    if not phone_normalized:
        return []
    stmt = select(Lead).where(Lead.phone_normalized == phone_normalized)
    if exclude_lead_id is not None:
        stmt = stmt.where(Lead.id != exclude_lead_id)
    stmt = stmt.order_by(Lead.updated_at.desc(), Lead.id.desc())
    return list(db.scalars(stmt).all())


def _apply_lead_filters(
    stmt,
    status_filter: Optional[LeadStatusLiteral],
    search: Optional[str],
    due_today: bool,
    overdue: bool,
    upcoming: bool,
    tz_offset_minutes: int,
):
    if status_filter:
        stmt = stmt.where(Lead.status == status_filter)

    if search and search.strip():
        q = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                Lead.business_name.ilike(q),
                Lead.contact_person.ilike(q),
                Lead.phone.ilike(q),
                Lead.whatsapp_number.ilike(q),
                Lead.summary.ilike(q),
            )
        )

    if due_today or overdue or upcoming:
        clamped_offset = max(-840, min(840, tz_offset_minutes))
        now = utc_now()
        local_now = now + timedelta(minutes=clamped_offset)
        local_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
        local_end = local_start + timedelta(days=1)
        utc_start = local_start - timedelta(minutes=clamped_offset)
        utc_end = local_end - timedelta(minutes=clamped_offset)

        if not status_filter:
            stmt = stmt.where(Lead.status.notin_(["Not Interested", "Converted"]))

        date_clauses = []
        if overdue and due_today:
            date_clauses.append(
                and_(
                    Lead.next_follow_up_at.is_not(None),
                    Lead.next_follow_up_at < utc_end,
                )
            )
        else:
            if overdue:
                date_clauses.append(
                    and_(
                        Lead.next_follow_up_at.is_not(None),
                        Lead.next_follow_up_at < now,
                    )
                )
            if due_today:
                date_clauses.append(
                    and_(
                        Lead.next_follow_up_at.is_not(None),
                        Lead.next_follow_up_at >= utc_start,
                        Lead.next_follow_up_at < utc_end,
                    )
                )

        if upcoming:
            date_clauses.append(
                and_(
                    Lead.next_follow_up_at.is_not(None),
                    Lead.next_follow_up_at >= utc_end,
                )
            )

        if date_clauses:
            stmt = stmt.where(or_(*date_clauses))

        stmt = stmt.order_by(Lead.next_follow_up_at.asc(), Lead.id.asc())
    else:
        stmt = stmt.order_by(Lead.updated_at.desc(), Lead.id.desc())

    return stmt


@router.get("/check-phone", response_model=PhoneCheckResponse)
def check_duplicate_phone(
    phone: str = Query(..., min_length=3, max_length=32),
    exclude_id: Optional[int] = Query(default=None, ge=1),
    db: Session = Depends(get_db),
) -> PhoneCheckResponse:
    """Check whether a phone number already exists on another lead."""
    normalized = normalize_phone(phone)
    matches = _find_phone_matches(db, normalized, exclude_lead_id=exclude_id)
    return PhoneCheckResponse(
        exists=len(matches) > 0,
        matches=[LeadSummaryRef.model_validate(m) for m in matches],
    )


@router.get("/export")
def export_leads_csv(
    status_filter: Optional[LeadStatusLiteral] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None, max_length=120),
    db: Session = Depends(get_db),
):
    """Stream leads as a UTF-8 CSV download."""
    stmt = select(Lead).options(selectinload(Lead.call_logs))
    stmt = _apply_lead_filters(
        stmt=stmt,
        status_filter=status_filter,
        search=search,
        due_today=False,
        overdue=False,
        upcoming=False,
        tz_offset_minutes=0,
    )
    leads = list(db.scalars(stmt).all())

    def iter_csv() -> Iterator[bytes]:
        buf = io.StringIO()
        # Emit UTF-8 BOM for clean Excel compatibility
        buf.write("\ufeff")
        writer = csv.writer(buf)
        writer.writerow(
            [
                "ID",
                "Business Name",
                "Contact Person",
                "Phone",
                "WhatsApp",
                "Status",
                "Next Follow-Up (UTC)",
                "Conversation Summary",
                "Call Count",
                "Last Call At (UTC)",
                "Last Call Outcome",
                "Created At (UTC)",
                "Updated At (UTC)",
            ]
        )
        yield buf.getvalue().encode("utf-8")
        buf.seek(0)
        buf.truncate(0)

        for lead in leads:
            last_call = lead.call_logs[0] if lead.call_logs else None
            next_fu = ensure_utc(lead.next_follow_up_at)
            created = ensure_utc(lead.created_at)
            updated = ensure_utc(lead.updated_at)
            last_called = ensure_utc(last_call.called_at) if last_call else None

            writer.writerow(
                [
                    lead.id,
                    sanitize_csv_cell(lead.business_name),
                    sanitize_csv_cell(lead.contact_person or ""),
                    sanitize_csv_cell(lead.phone),
                    sanitize_csv_cell(
                        lead.phone if lead.whatsapp_same_as_phone else (lead.whatsapp_number or "")
                    ),
                    sanitize_csv_cell(lead.status),
                    next_fu.isoformat() if next_fu else "",
                    sanitize_csv_cell(lead.summary or ""),
                    len(lead.call_logs),
                    last_called.isoformat() if last_called else "",
                    sanitize_csv_cell(last_call.outcome if last_call else ""),
                    created.isoformat() if created else "",
                    updated.isoformat() if updated else "",
                ]
            )
            yield buf.getvalue().encode("utf-8")
            buf.seek(0)
            buf.truncate(0)

    filename_date = utc_now().strftime("%Y-%m-%d")
    headers = {
        "Content-Disposition": f'attachment; filename="ascii-leaddesk-leads-{filename_date}.csv"',
        "Cache-Control": "no-store",
    }
    return StreamingResponse(iter_csv(), media_type="text/csv; charset=utf-8", headers=headers)


@router.get("", response_model=List[LeadOut])
def list_leads(
    status_filter: Optional[LeadStatusLiteral] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None, max_length=120),
    due_today: bool = Query(default=False),
    overdue: bool = Query(default=False),
    upcoming: bool = Query(default=False),
    tz_offset_minutes: int = Query(default=0, ge=-840, le=840),
    db: Session = Depends(get_db),
) -> List[LeadOut]:
    """List leads with optional status, search, and follow-up schedule filters."""
    stmt = select(Lead).options(selectinload(Lead.call_logs))
    stmt = _apply_lead_filters(
        stmt=stmt,
        status_filter=status_filter,
        search=search,
        due_today=due_today,
        overdue=overdue,
        upcoming=upcoming,
        tz_offset_minutes=tz_offset_minutes,
    )
    leads = list(db.scalars(stmt).all())
    return [LeadOut.model_validate(lead) for lead in leads]


@router.post("", response_model=LeadOut, status_code=status.HTTP_201_CREATED)
def create_lead(payload: LeadCreate, db: Session = Depends(get_db)):
    """Create a new lead with duplicate-phone warning detection."""
    phone_norm = normalize_phone(payload.phone)
    matches = _find_phone_matches(db, phone_norm)

    if matches and not payload.allow_duplicate:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "detail": "A lead with this phone number already exists.",
                "code": "DUPLICATE_PHONE",
                "existing_leads": [
                    LeadSummaryRef.model_validate(m).model_dump() for m in matches
                ],
            },
        )

    now = utc_now()
    whatsapp_number = payload.phone if payload.whatsapp_same_as_phone else payload.whatsapp_number
    lead = Lead(
        business_name=payload.business_name,
        contact_person=payload.contact_person,
        phone=payload.phone,
        phone_normalized=phone_norm,
        whatsapp_number=whatsapp_number,
        whatsapp_same_as_phone=payload.whatsapp_same_as_phone,
        status=payload.status,
        summary=payload.summary,
        next_follow_up_at=payload.next_follow_up_at,
        created_at=now,
        updated_at=now,
    )
    db.add(lead)
    db.commit()
    db.refresh(lead)

    out = LeadOut.model_validate(lead)
    if matches:
        names = ", ".join(m.business_name for m in matches[:2])
        out.duplicate_warning = f"Saved alongside existing lead(s) with the same phone: {names}."
    return out


@router.get("/{lead_id}", response_model=LeadOut)
def get_lead(lead_id: int, db: Session = Depends(get_db)) -> LeadOut:
    """Retrieve a single lead and its call history."""
    stmt = select(Lead).options(selectinload(Lead.call_logs)).where(Lead.id == lead_id)
    lead = db.scalars(stmt).first()
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")
    return LeadOut.model_validate(lead)


@router.patch("/{lead_id}", response_model=LeadOut)
def update_lead(lead_id: int, payload: LeadUpdate, db: Session = Depends(get_db)):
    """Partially update a lead record."""
    stmt = select(Lead).options(selectinload(Lead.call_logs)).where(Lead.id == lead_id)
    lead = db.scalars(stmt).first()
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")

    fields_set = payload.model_fields_set
    duplicate_warning: Optional[str] = None

    if "phone" in fields_set and payload.phone is not None:
        phone_norm = normalize_phone(payload.phone)
        matches = _find_phone_matches(db, phone_norm, exclude_lead_id=lead_id)
        if matches and not payload.allow_duplicate:
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content={
                    "detail": "Another lead with this phone number already exists.",
                    "code": "DUPLICATE_PHONE",
                    "existing_leads": [
                        LeadSummaryRef.model_validate(m).model_dump() for m in matches
                    ],
                },
            )
        lead.phone = payload.phone
        lead.phone_normalized = phone_norm
        if matches:
            names = ", ".join(m.business_name for m in matches[:2])
            duplicate_warning = f"Updated alongside existing lead(s) with the same phone: {names}."

    if "business_name" in fields_set and payload.business_name is not None:
        lead.business_name = payload.business_name
    if "contact_person" in fields_set:
        lead.contact_person = payload.contact_person
    if "whatsapp_same_as_phone" in fields_set and payload.whatsapp_same_as_phone is not None:
        lead.whatsapp_same_as_phone = payload.whatsapp_same_as_phone
    if "whatsapp_number" in fields_set:
        lead.whatsapp_number = payload.whatsapp_number
    if lead.whatsapp_same_as_phone:
        lead.whatsapp_number = lead.phone
    if "status" in fields_set and payload.status is not None:
        lead.status = payload.status
    if "summary" in fields_set:
        lead.summary = payload.summary
    if "next_follow_up_at" in fields_set:
        lead.next_follow_up_at = payload.next_follow_up_at

    lead.updated_at = utc_now()
    db.commit()
    db.refresh(lead)

    out = LeadOut.model_validate(lead)
    out.duplicate_warning = duplicate_warning
    return out


@router.delete("/{lead_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_lead(lead_id: int, db: Session = Depends(get_db)) -> Response:
    """Delete a lead and its call history."""
    lead = db.get(Lead, lead_id)
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")
    db.delete(lead)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{lead_id}/calls", response_model=CallLogResponse, status_code=status.HTTP_201_CREATED)
def log_call(lead_id: int, payload: CallLogCreate, db: Session = Depends(get_db)) -> CallLogResponse:
    """Append a call history log and optionally update status, follow-up, and summary."""
    stmt = select(Lead).options(selectinload(Lead.call_logs)).where(Lead.id == lead_id)
    lead = db.scalars(stmt).first()
    if lead is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")

    now = utc_now()
    call_entry = CallLog(
        lead_id=lead.id,
        called_at=payload.called_at or now,
        outcome=payload.outcome,
        note=payload.note,
        created_at=now,
    )
    db.add(call_entry)
    db.flush()

    if payload.recording_id is not None:
        rec = db.get(CallRecording, payload.recording_id)
        if rec is not None:
            rec.call_log_id = call_entry.id
            rec.lead_id = lead.id

    fields_set = payload.model_fields_set
    if "status" in fields_set and payload.status is not None:
        lead.status = payload.status
    if payload.clear_follow_up:
        lead.next_follow_up_at = None
    elif "next_follow_up_at" in fields_set:
        lead.next_follow_up_at = payload.next_follow_up_at
    if "summary" in fields_set:
        lead.summary = payload.summary

    lead.updated_at = now
    db.commit()
    db.refresh(call_entry)
    db.refresh(lead)

    return CallLogResponse(
        call_log=CallLogOut.model_validate(call_entry),
        lead=LeadOut.model_validate(lead),
    )
