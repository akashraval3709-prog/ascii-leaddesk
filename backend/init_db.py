"""Initialize database tables for ASCII LeadDesk."""

import argparse

from app.database import Base, get_engine
from app.models import CallLog, Lead  # noqa: F401
from seed import seed_sample_leads


def init_tables() -> None:
    engine = get_engine()
    Base.metadata.create_all(bind=engine)
    print("Database tables initialized successfully (leads, call_logs).")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Initialize ASCII LeadDesk database tables.")
    parser.add_argument("--seed", action="store_true", help="Also insert sample ASCII WEB STUDIO leads.")
    args = parser.parse_args()

    init_tables()
    if args.seed:
        seed_sample_leads()
