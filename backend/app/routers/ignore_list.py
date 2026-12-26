from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import IgnoredNumber
from app.schemas import IgnoredNumberBulkCreate, IgnoredNumberCreate, IgnoredNumberOut
from app.utils import normalize_phone, utc_now

router = APIRouter(prefix="/api/ignore-list", tags=["Ignore List"])


@router.get("", response_model=List[IgnoredNumberOut])
def list_ignored_numbers(db: Session = Depends(get_db)) -> List[IgnoredNumberOut]:
    """List all ignored phone numbers ordered by newest first."""
    stmt = select(IgnoredNumber).order_by(IgnoredNumber.id.desc())
    rows = list(db.scalars(stmt).all())
    return [IgnoredNumberOut.model_validate(r) for r in rows]


@router.post("", response_model=IgnoredNumberOut, status_code=status.HTTP_201_CREATED)
def add_ignored_number(
    payload: IgnoredNumberCreate, db: Session = Depends(get_db)
) -> IgnoredNumberOut:
    """Add or update a single phone number in the Ignore List."""
    norm = normalize_phone(payload.phone)
    existing = db.scalars(
        select(IgnoredNumber).where(IgnoredNumber.phone_normalized == norm)
    ).first()
    if existing:
        if payload.label and not existing.label:
            existing.label = payload.label
            db.commit()
            db.refresh(existing)
        return IgnoredNumberOut.model_validate(existing)

    row = IgnoredNumber(
        phone=payload.phone,
        phone_normalized=norm,
        label=payload.label,
        source=payload.source,
        created_at=utc_now(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return IgnoredNumberOut.model_validate(row)


@router.post("/bulk", response_model=dict)
def bulk_import_ignored_numbers(
    payload: IgnoredNumberBulkCreate, db: Session = Depends(get_db)
) -> dict:
    """Bulk import phone numbers (e.g., initial phone contacts) into Ignore List."""
    existing_norms = set(db.scalars(select(IgnoredNumber.phone_normalized)).all())
    now = utc_now()
    added = 0
    seen_in_batch = set()

    for item in payload.items:
        norm = normalize_phone(item.phone)
        if len(norm) < 7 or norm in existing_norms or norm in seen_in_batch:
            continue
        seen_in_batch.add(norm)
        db.add(
            IgnoredNumber(
                phone=item.phone,
                phone_normalized=norm,
                label=item.label,
                source=item.source,
                created_at=now,
            )
        )
        added += 1

    if added > 0:
        db.commit()

    return {"added": added, "total": len(existing_norms) + added}


@router.delete("/by-phone", status_code=status.HTTP_204_NO_CONTENT)
def remove_ignored_by_phone(
    phone: str = Query(..., min_length=3, max_length=32),
    db: Session = Depends(get_db),
) -> Response:
    """Remove an ignored number by phone value."""
    norm = normalize_phone(phone)
    row = db.scalars(select(IgnoredNumber).where(IgnoredNumber.phone_normalized == norm)).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ignored number not found.")
    db.delete(row)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{ignore_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_ignored_number(ignore_id: int, db: Session = Depends(get_db)) -> Response:
    """Remove a phone number from the Ignore List."""
    row = db.get(IgnoredNumber, ignore_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ignored number not found.")
    db.delete(row)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
