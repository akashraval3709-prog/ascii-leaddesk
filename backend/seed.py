"""Seed realistic sample leads for ASCII WEB STUDIO."""

import argparse
from datetime import timedelta

from sqlalchemy import func, select

from app.database import Base, get_engine, get_session_factory
from app.models import CallLog, Lead
from app.utils import normalize_phone, utc_now


def seed_sample_leads(force: bool = False) -> int:
    engine = get_engine()
    Base.metadata.create_all(bind=engine)
    session_factory = get_session_factory()

    now = utc_now()
    # Anchor today at 10:30 AM IST (~05:00 UTC) and 4:00 PM IST (~10:30 UTC)
    today_morning = now.replace(hour=5, minute=0, second=0, microsecond=0)

    samples = [
        {
            "business_name": "SmileCraft Dental Studio",
            "contact_person": "Dr. Aarav Mehta",
            "phone": "+91 98250 11223",
            "whatsapp_same_as_phone": True,
            "status": "Follow-Up",
            "summary": "Needs a mobile-first clinic website with WhatsApp appointment booking and Google Maps SEO.",
            "next_follow_up_at": now - timedelta(hours=3),
            "calls": [
                {
                    "called_at": now - timedelta(days=3, hours=2),
                    "outcome": "Connected",
                    "note": "Initial intro call. Interested in Rs 18k clinic website package.",
                },
                {
                    "called_at": now - timedelta(days=1, hours=4),
                    "outcome": "Busy / Callback",
                    "note": "With patient; asked to call back today with portfolio links.",
                },
            ],
        },
        {
            "business_name": "Navrang Marble & Granites",
            "contact_person": "Rakesh Patel",
            "phone": "+91 98795 44556",
            "whatsapp_same_as_phone": True,
            "status": "Interested",
            "summary": "Wants B2B product catalog website with PDF brochure download & inquiry form.",
            "next_follow_up_at": today_morning + timedelta(hours=5),
            "calls": [
                {
                    "called_at": now - timedelta(days=2),
                    "outcome": "Connected",
                    "note": "Shared 3 tile/stone websites on WhatsApp. Liked minimalist layout.",
                },
            ],
        },
        {
            "business_name": "Apex CA & Tax Advisory",
            "contact_person": "CA Neha Shah",
            "phone": "+91 97240 88991",
            "whatsapp_number": "+91 97240 88992",
            "whatsapp_same_as_phone": False,
            "status": "New",
            "summary": "Referral from existing client. Looking to redesign outdated WordPress site.",
            "next_follow_up_at": now + timedelta(hours=1),
            "calls": [],
        },
        {
            "business_name": "Kesar Heritage Boutique Hotel",
            "contact_person": "Vikram Jadeja",
            "phone": "+91 99099 33445",
            "whatsapp_same_as_phone": True,
            "status": "Follow-Up",
            "summary": "Direct room booking inquiry site to reduce OTA commissions. Budget approved.",
            "next_follow_up_at": (now + timedelta(days=2)).replace(hour=5, minute=0, second=0, microsecond=0),
            "calls": [
                {
                    "called_at": now - timedelta(days=4),
                    "outcome": "Meeting Booked",
                    "note": "Demo meeting done. Asked for 2-day turnaround on proposal.",
                },
                {
                    "called_at": now - timedelta(days=1),
                    "outcome": "WhatsApp Sent",
                    "note": "Sent custom proposal PDF and timeline.",
                },
            ],
        },
        {
            "business_name": "Zenith Fitness & CrossFit",
            "contact_person": "Karan Malhotra",
            "phone": "+91 98981 77665",
            "whatsapp_same_as_phone": True,
            "status": "Interested",
            "summary": "Landing page + Meta Ads lead funnel for new branch launch next month.",
            "next_follow_up_at": (now + timedelta(days=3)).replace(hour=6, minute=30, second=0, microsecond=0),
            "calls": [
                {
                    "called_at": now - timedelta(days=1, hours=1),
                    "outcome": "Connected",
                    "note": "Wants fast landing page + trainer schedule section.",
                },
            ],
        },
        {
            "business_name": "Vastra Looms Ethnic Wear",
            "contact_person": "Meera Desai",
            "phone": "+91 98241 55667",
            "whatsapp_same_as_phone": True,
            "status": "Converted",
            "summary": "Signed Shopify + custom lookbook retainer. 50% advance received.",
            "next_follow_up_at": None,
            "calls": [
                {
                    "called_at": now - timedelta(days=6),
                    "outcome": "Connected",
                    "note": "Discussed catalog migration from Instagram.",
                },
                {
                    "called_at": now - timedelta(days=2),
                    "outcome": "Converted",
                    "note": "Invoice paid; kickoff scheduled for Monday.",
                },
            ],
        },
        {
            "business_name": "Metro Tyre & Wheel Care",
            "contact_person": "Sureshbhai",
            "phone": "+91 94260 22110",
            "whatsapp_same_as_phone": True,
            "status": "Not Interested",
            "summary": "Currently relying on offline walk-ins; not looking for web presence this quarter.",
            "next_follow_up_at": None,
            "calls": [
                {
                    "called_at": now - timedelta(days=5),
                    "outcome": "Not Interested",
                    "note": "Polite decline; keep in archive for festive season outreach.",
                },
            ],
        },
    ]

    with session_factory() as db:
        existing_count = db.scalar(select(func.count(Lead.id))) or 0
        if existing_count > 0 and not force:
            print(f"Database already contains {existing_count} leads. Pass --force to add sample leads anyway.")
            return 0

        created = 0
        for item in samples:
            phone = item["phone"]
            lead = Lead(
                business_name=item["business_name"],
                contact_person=item.get("contact_person"),
                phone=phone,
                phone_normalized=normalize_phone(phone),
                whatsapp_number=phone if item["whatsapp_same_as_phone"] else item.get("whatsapp_number"),
                whatsapp_same_as_phone=item["whatsapp_same_as_phone"],
                status=item["status"],
                summary=item.get("summary"),
                next_follow_up_at=item.get("next_follow_up_at"),
                created_at=now - timedelta(days=6),
                updated_at=now,
            )
            db.add(lead)
            db.flush()

            for call in item["calls"]:
                db.add(
                    CallLog(
                        lead_id=lead.id,
                        called_at=call["called_at"],
                        outcome=call["outcome"],
                        note=call["note"],
                        created_at=call["called_at"],
                    )
                )
            created += 1

        db.commit()
        print(f"Seeded {created} sample ASCII WEB STUDIO leads.")
        return created


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Seed sample ASCII WEB STUDIO leads.")
    parser.add_argument("--force", action="store_true", help="Insert sample leads even if table is non-empty.")
    args = parser.parse_args()
    seed_sample_leads(force=args.force)
