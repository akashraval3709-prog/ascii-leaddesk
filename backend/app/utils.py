import re
from datetime import datetime, timezone
from typing import Optional

_NON_DIGIT_RE = re.compile(r"\D+")


def utc_now() -> datetime:
    """Return current timezone-aware UTC datetime."""
    return datetime.now(timezone.utc)


def ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """Normalize any datetime to timezone-aware UTC."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def normalize_phone(raw_phone: str) -> str:
    """Extract digits for consistent phone duplicate matching.

    For numbers with >= 10 digits (e.g. +91 98765 43210 vs 09876543210 vs 9876543210),
    returns the trailing 10 digits so country/trunk prefix differences still match.
    """
    digits = _NON_DIGIT_RE.sub("", raw_phone or "")
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def sanitize_csv_cell(value: object) -> str:
    """Prevent CSV formula injection in spreadsheet tools."""
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text
