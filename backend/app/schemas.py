from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.utils import ensure_utc, normalize_phone

LeadStatusLiteral = Literal["New", "Interested", "Follow-Up", "Not Interested", "Converted"]
CallOutcomeLiteral = Literal[
    "Connected",
    "No Answer",
    "Busy / Callback",
    "Voicemail",
    "WhatsApp Sent",
    "Meeting Booked",
    "Not Interested",
    "Converted",
]


def _clean_optional_str(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    stripped = value.strip()
    return stripped if stripped else None


def _validate_phone_digits(value: str, field_label: str = "Phone number") -> str:
    cleaned = value.strip()
    digits = normalize_phone(cleaned)
    if len(digits) < 7:
        raise ValueError(f"{field_label} must contain at least 7 digits.")
    if len(cleaned) > 32:
        raise ValueError(f"{field_label} must be 32 characters or fewer.")
    return cleaned


class CallLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    lead_id: int
    called_at: datetime
    outcome: str
    note: Optional[str] = None
    created_at: datetime
    recording_id: Optional[int] = None
    has_audio: bool = False
    transcript: Optional[str] = None

    @field_validator("called_at", "created_at", mode="after")
    @classmethod
    def _normalize_dt(cls, v: datetime) -> datetime:
        return ensure_utc(v) or v

    @model_validator(mode="before")
    @classmethod
    def _attach_recording_meta(cls, data):
        # Support ORM CallLog instance cleanly
        if hasattr(data, "__dict__") and hasattr(data, "recording"):
            rec = getattr(data, "recording", None)
            return {
                "id": data.id,
                "lead_id": data.lead_id,
                "called_at": data.called_at,
                "outcome": data.outcome,
                "note": data.note,
                "created_at": data.created_at,
                "recording_id": rec.id if rec else None,
                "has_audio": bool(rec and (rec.size_bytes or 0) > 0),
                "transcript": rec.transcript if rec else None,
            }
        return data


class CallLogCreate(BaseModel):
    outcome: CallOutcomeLiteral
    note: Optional[str] = Field(default=None, max_length=2000)
    called_at: Optional[datetime] = None
    status: Optional[LeadStatusLiteral] = None
    next_follow_up_at: Optional[datetime] = None
    clear_follow_up: bool = False
    summary: Optional[str] = Field(default=None, max_length=2000)
    recording_id: Optional[int] = None

    @field_validator("note", "summary", mode="before")
    @classmethod
    def _strip_optional(cls, v: Optional[str]) -> Optional[str]:
        return _clean_optional_str(v)

    @field_validator("called_at", "next_follow_up_at", mode="after")
    @classmethod
    def _normalize_dt(cls, v: Optional[datetime]) -> Optional[datetime]:
        return ensure_utc(v)


class LeadBase(BaseModel):
    business_name: str = Field(..., min_length=1, max_length=180)
    contact_person: Optional[str] = Field(default=None, max_length=120)
    phone: str = Field(..., min_length=7, max_length=32)
    whatsapp_number: Optional[str] = Field(default=None, max_length=32)
    whatsapp_same_as_phone: bool = True
    status: LeadStatusLiteral = "New"
    summary: Optional[str] = Field(default=None, max_length=2000)
    next_follow_up_at: Optional[datetime] = None

    @field_validator("business_name", mode="before")
    @classmethod
    def _strip_business_name(cls, v: str) -> str:
        if not isinstance(v, str) or not v.strip():
            raise ValueError("Business name is required.")
        return v.strip()

    @field_validator("contact_person", "summary", "whatsapp_number", mode="before")
    @classmethod
    def _strip_optional(cls, v: Optional[str]) -> Optional[str]:
        return _clean_optional_str(v)

    @field_validator("phone", mode="before")
    @classmethod
    def _validate_phone(cls, v: str) -> str:
        if not isinstance(v, str):
            raise ValueError("Phone number is required.")
        return _validate_phone_digits(v, "Phone number")

    @field_validator("whatsapp_number", mode="after")
    @classmethod
    def _validate_whatsapp(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _validate_phone_digits(v, "WhatsApp number")

    @field_validator("next_follow_up_at", mode="after")
    @classmethod
    def _normalize_follow_up(cls, v: Optional[datetime]) -> Optional[datetime]:
        return ensure_utc(v)

    @model_validator(mode="after")
    def _sync_whatsapp(self) -> "LeadBase":
        if self.whatsapp_same_as_phone:
            self.whatsapp_number = self.phone
        return self


class LeadCreate(LeadBase):
    allow_duplicate: bool = False


class LeadUpdate(BaseModel):
    business_name: Optional[str] = Field(default=None, min_length=1, max_length=180)
    contact_person: Optional[str] = Field(default=None, max_length=120)
    phone: Optional[str] = Field(default=None, min_length=7, max_length=32)
    whatsapp_number: Optional[str] = Field(default=None, max_length=32)
    whatsapp_same_as_phone: Optional[bool] = None
    status: Optional[LeadStatusLiteral] = None
    summary: Optional[str] = Field(default=None, max_length=2000)
    next_follow_up_at: Optional[datetime] = None
    allow_duplicate: bool = False

    @field_validator("business_name", mode="before")
    @classmethod
    def _strip_business_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        if not isinstance(v, str) or not v.strip():
            raise ValueError("Business name cannot be blank.")
        return v.strip()

    @field_validator("contact_person", "summary", "whatsapp_number", mode="before")
    @classmethod
    def _strip_optional(cls, v: Optional[str]) -> Optional[str]:
        return _clean_optional_str(v)

    @field_validator("phone", mode="before")
    @classmethod
    def _validate_phone(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        if not isinstance(v, str):
            raise ValueError("Phone number must be a string.")
        return _validate_phone_digits(v, "Phone number")

    @field_validator("whatsapp_number", mode="after")
    @classmethod
    def _validate_whatsapp(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _validate_phone_digits(v, "WhatsApp number")

    @field_validator("next_follow_up_at", mode="after")
    @classmethod
    def _normalize_follow_up(cls, v: Optional[datetime]) -> Optional[datetime]:
        return ensure_utc(v)


class LeadSummaryRef(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    business_name: str
    phone: str
    status: str


class PhoneCheckResponse(BaseModel):
    exists: bool
    matches: List[LeadSummaryRef] = Field(default_factory=list)


class LeadOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    business_name: str
    contact_person: Optional[str] = None
    phone: str
    whatsapp_number: Optional[str] = None
    whatsapp_same_as_phone: bool
    status: str
    summary: Optional[str] = None
    next_follow_up_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    call_logs: List[CallLogOut] = Field(default_factory=list)
    duplicate_warning: Optional[str] = None

    @field_validator("next_follow_up_at", "created_at", "updated_at", mode="after")
    @classmethod
    def _normalize_dt(cls, v: Optional[datetime]) -> Optional[datetime]:
        return ensure_utc(v)


class CallLogResponse(BaseModel):
    call_log: CallLogOut
    lead: LeadOut


class IgnoredNumberCreate(BaseModel):
    phone: str = Field(..., min_length=3, max_length=32)
    label: Optional[str] = Field(default=None, max_length=120)
    source: Literal["contacts_import", "manual", "notification"] = "manual"

    @field_validator("phone", mode="before")
    @classmethod
    def _validate_phone(cls, v: str) -> str:
        return _validate_phone_digits(v, "Phone number")

    @field_validator("label", mode="before")
    @classmethod
    def _clean_label(cls, v: Optional[str]) -> Optional[str]:
        return _clean_optional_str(v)


class IgnoredNumberBulkCreate(BaseModel):
    items: List[IgnoredNumberCreate] = Field(..., max_length=5000)


class IgnoredNumberOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    phone: str
    phone_normalized: str
    label: Optional[str] = None
    source: str
    created_at: datetime

    @field_validator("created_at", mode="after")
    @classmethod
    def _normalize_dt(cls, v: datetime) -> datetime:
        return ensure_utc(v) or v


class AIExtractionOut(BaseModel):
    is_business_call: bool = True
    business_name: Optional[str] = None
    contact_person: Optional[str] = None
    phone: Optional[str] = None
    summary: str = ""
    summary_gu: str = ""
    call_note: str = ""
    call_note_gu: str = ""
    call_outcome: CallOutcomeLiteral = "Connected"
    status: LeadStatusLiteral = "Follow-Up"
    next_follow_up_at: Optional[datetime] = None
    transcript: Optional[str] = None
    transcript_gu: Optional[str] = None
    recording_id: Optional[int] = None
    matched_lead: Optional[LeadSummaryRef] = None
    saved_lead: Optional[LeadOut] = None
    skipped_reason: Optional[str] = None


class AITranslateIn(BaseModel):
    texts: List[str] = Field(..., min_length=1, max_length=25)
    target_lang: Literal["en", "gu"] = "gu"


class AITranslateOut(BaseModel):
    target_lang: Literal["en", "gu"]
    translations: List[str]


class AIJobCreateOut(BaseModel):
    job_id: int
    status: str


class AIJobStatusOut(BaseModel):
    job_id: int
    status: str
    progress_pct: int = 0
    stage: Optional[str] = None
    error_detail: Optional[str] = None
    result: Optional[AIExtractionOut] = None

