import os
from functools import lru_cache
from pathlib import Path
from typing import List

from dotenv import load_dotenv

# Load backend/.env if present (safe no-op in production where Render injects env vars)
_BACKEND_DIR = Path(__file__).resolve().parent.parent
load_dotenv(_BACKEND_DIR / ".env")


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _parse_origins(raw: str | None) -> List[str]:
    if not raw:
        return [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ]
    origins: List[str] = []
    for item in raw.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned:
            origins.append(cleaned)
    return origins


class Settings:
    """Application settings loaded from environment variables."""

    def __init__(self) -> None:
        self.app_name: str = "ASCII LeadDesk API"
        self.app_env: str = os.getenv("APP_ENV", "development").strip().lower()
        self.database_url: str = os.getenv("DATABASE_URL", "").strip()
        self.db_ssl_ca: str = os.getenv("DB_SSL_CA", "").strip()
        self.db_ssl_disabled: bool = _parse_bool(os.getenv("DB_SSL_DISABLED"), default=False)
        self.allowed_origins: List[str] = _parse_origins(os.getenv("ALLOWED_ORIGINS"))
        self.auto_create_tables: bool = _parse_bool(os.getenv("AUTO_CREATE_TABLES"), default=True)
        self.gemini_api_key: str = os.getenv("GEMINI_API_KEY", "").strip()
        self.gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-helium").strip() or "gemini-helium"
        self.auto_delete_audio: bool = _parse_bool(os.getenv("AUTO_DELETE_AUDIO"), default=False)
        self.max_audio_mb: int = max(1, min(200, int(os.getenv("MAX_AUDIO_MB", "100") or "100")))
        self.github_repo: str = os.getenv("GITHUB_REPO", "akashraval3709-prog/ascii-leaddesk").strip()
        self.jwt_secret: str = os.getenv("JWT_SECRET", "").strip()
        self.jwt_expire_days: int = max(1, min(365, int(os.getenv("JWT_EXPIRE_DAYS", "30") or "30")))
        self.resend_api_key: str = os.getenv("RESEND_API_KEY", "").strip()
        self.brevo_api_key: str = os.getenv("BREVO_API_KEY", "").strip()
        self.email_from: str = os.getenv("EMAIL_FROM", "ASCII LeadDesk <onboarding@resend.dev>").strip()


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
