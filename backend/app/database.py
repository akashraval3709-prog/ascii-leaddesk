import os
from typing import Any, Dict, Generator, Tuple
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import certifi
from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    """SQLAlchemy declarative base for all models."""


def prepare_database_url_and_args(
    raw_url: str,
    ssl_ca: str = "",
    ssl_disabled: bool = False,
) -> Tuple[str, Dict[str, Any]]:
    """Normalize TiDB/MySQL or SQLite URLs and configure SSL/pooling safely."""
    if not raw_url:
        raise RuntimeError(
            "DATABASE_URL is not configured. Set DATABASE_URL in backend/.env "
            "(see backend/.env.example for TiDB Cloud Serverless format)."
        )

    url = raw_url.strip()
    if url.startswith("mysql://"):
        url = "mysql+pymysql://" + url[len("mysql://"):]

    parsed = urlparse(url)
    scheme = parsed.scheme.lower()

    if scheme.startswith("sqlite"):
        return url, {"connect_args": {"check_same_thread": False}}

    # Strip MySQL/TiDB URL query parameters that PyMySQL does not accept directly
    query_pairs = parse_qsl(parsed.query, keep_blank_values=True)
    filtered_pairs = []
    ca_from_url = ""
    for key, val in query_pairs:
        lower_key = key.lower()
        if lower_key in {"ssl-mode", "ssl_mode", "ssl_verify_identity", "sslaccept", "ssl"}:
            continue
        if lower_key == "ssl_ca":
            ca_from_url = val
            continue
        filtered_pairs.append((key, val))

    clean_query = urlencode(filtered_pairs)
    clean_url = urlunparse(parsed._replace(query=clean_query))

    engine_kwargs: Dict[str, Any] = {
        "pool_pre_ping": True,
        "pool_recycle": 280,
        "pool_size": 5,
        "max_overflow": 10,
    }

    if not ssl_disabled and scheme.startswith("mysql"):
        resolved_ca = ""
        if ssl_ca and os.path.isfile(ssl_ca):
            resolved_ca = ssl_ca
        elif ca_from_url and os.path.isfile(ca_from_url):
            resolved_ca = ca_from_url
        else:
            resolved_ca = certifi.where()

        engine_kwargs["connect_args"] = {
            "ssl": {
                "ca": resolved_ca,
            }
        }

    return clean_url, engine_kwargs


_engine: Engine | None = None
_SessionLocal: sessionmaker[Session] | None = None


def get_engine() -> Engine:
    global _engine, _SessionLocal
    if _engine is None:
        settings = get_settings()
        clean_url, engine_kwargs = prepare_database_url_and_args(
            raw_url=settings.database_url,
            ssl_ca=settings.db_ssl_ca,
            ssl_disabled=settings.db_ssl_disabled,
        )
        _engine = create_engine(clean_url, **engine_kwargs)
        _SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=_engine)
    return _engine


def get_session_factory() -> sessionmaker[Session]:
    if _SessionLocal is None:
        get_engine()
    assert _SessionLocal is not None
    return _SessionLocal


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy session."""
    session_factory = get_session_factory()
    db = session_factory()
    try:
        yield db
    finally:
        db.close()
