from datetime import datetime
from typing import List, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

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
