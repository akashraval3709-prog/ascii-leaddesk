from datetime import datetime
from typing import List, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, LargeBinary, String, Text
from sqlalchemy.orm import Mapped, deferred, mapped_column, relationship

from app.database import Base
from app.utils import utc_now

LEAD_STATUSES = (
    "New",
    "Interested",
    "Follow-Up",
    "Not Interested",
    "Converted",
)

CALL_OUTCOMES = (
    "Connected",
    "No Answer",
    "Busy / Callback",
    "Voicemail",
    "WhatsApp Sent",
    "Meeting Booked",
    "Not Interested",
    "Converted",
)


class Lead(Base):
    """Client/Lead outreach record replacing paper notebooks."""

    __tablename__ = "leads"
    __table_args__ = (
        Index("ix_leads_status", "status"),
        Index("ix_leads_next_follow_up_at", "next_follow_up_at"),
        Index("ix_leads_phone", "phone"),
        Index("ix_leads_phone_normalized", "phone_normalized"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    business_name: Mapped[str] = mapped_column(String(180), nullable=False)
    contact_person: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    phone: Mapped[str] = mapped_column(String(32), nullable=False)
    phone_normalized: Mapped[str] = mapped_column(String(20), nullable=False)
    whatsapp_number: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    whatsapp_same_as_phone: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="New")
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    next_follow_up_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )

    call_logs: Mapped[List["CallLog"]] = relationship(
        "CallLog",
        back_populates="lead",
        cascade="all, delete-orphan",
        order_by="desc(CallLog.called_at), desc(CallLog.id)",
        lazy="selectin",
    )


class CallLog(Base):
    """Individual call/outreach attempt history for a lead."""

    __tablename__ = "call_logs"
    __table_args__ = (
        Index("ix_call_logs_lead_id", "lead_id"),
        Index("ix_call_logs_called_at", "called_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    lead_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("leads.id", ondelete="CASCADE"), nullable=False
    )
    called_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    outcome: Mapped[str] = mapped_column(String(48), nullable=False)
    note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)

    lead: Mapped[Lead] = relationship("Lead", back_populates="call_logs")
    recording: Mapped[Optional["CallRecording"]] = relationship(
        "CallRecording",
        back_populates="call_log",
        cascade="all, delete-orphan",
        uselist=False,
        lazy="selectin",
    )


class CallRecording(Base):
    """Temporary stored call audio + AI transcript (removable via AUTO_DELETE_AUDIO)."""

    __tablename__ = "call_recordings"
    __table_args__ = (
        Index("ix_call_recordings_call_log_id", "call_log_id"),
        Index("ix_call_recordings_lead_id", "lead_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    call_log_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("call_logs.id", ondelete="CASCADE"), nullable=True
    )
    lead_id: Mapped[Optional[int]] = mapped_column(
        Integer, ForeignKey("leads.id", ondelete="CASCADE"), nullable=True
    )
    filename: Mapped[str] = mapped_column(String(255), nullable=False, default="recording.m4a")
    mime_type: Mapped[str] = mapped_column(String(64), nullable=False, default="audio/m4a")
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    audio_data: Mapped[Optional[bytes]] = deferred(
        mapped_column(LargeBinary(length=16_777_215), nullable=True)
    )
    transcript: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)

    call_log: Mapped[Optional[CallLog]] = relationship("CallLog", back_populates="recording")


class IgnoredNumber(Base):
    """Phone numbers excluded from call-end prompts and AI processing."""

    __tablename__ = "ignored_numbers"
    __table_args__ = (
        Index("ix_ignored_numbers_phone_normalized", "phone_normalized", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    phone: Mapped[str] = mapped_column(String(32), nullable=False)
    phone_normalized: Mapped[str] = mapped_column(String(20), nullable=False)
    label: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class AIJob(Base):
    """Background async AI audio processing job for arbitrarily long recordings."""

    __tablename__ = "ai_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued")
    error_detail: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    result_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class User(Base):
    """Team member account for shared ASCII LeadDesk CRM workspace."""

    __tablename__ = "users"
    __table_args__ = (
        Index("ix_users_email", "email", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    email: Mapped[str] = mapped_column(String(180), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class PasswordResetOTP(Base):
    """Hashed 6-digit email OTP codes for password reset."""

    __tablename__ = "password_reset_otps"
    __table_args__ = (
        Index("ix_password_reset_otps_email", "email"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(180), nullable=False)
    otp_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
