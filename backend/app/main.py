import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text, update
from sqlalchemy.exc import SQLAlchemyError

from app.auth import get_current_user
from app.config import get_settings
from app.database import Base, get_engine, get_session_factory
from app.models import AIJob
from app.routers.ai_calls import router as ai_calls_router
from app.routers.auth import router as auth_router
from app.routers.ignore_list import router as ignore_list_router
from app.routers.leads import router as leads_router
from app.utils import utc_now

logger = logging.getLogger("ascii_leaddesk")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    if settings.auto_create_tables and settings.database_url:
        try:
            engine = get_engine()
            Base.metadata.create_all(bind=engine)
            with get_session_factory()() as db:
                db.execute(
                    update(AIJob)
                    .where(AIJob.status.in_(["queued", "processing"]))
                    .values(
                        status="failed",
                        error_detail="Server restarted while processing; please retry.",
                        updated_at=utc_now(),
                    )
                )
                db.commit()
            logger.info("Database schema verified.")
        except Exception:
            logger.exception("Database schema initialization failed during startup.")
    yield


def create_app() -> FastAPI:
    settings = get_settings()

    app = FastAPI(
        title=settings.app_name,
        description="Open CRM & Follow-Up Tracker API for ASCII WEB STUDIO",
        version="1.0.0",
        docs_url="/docs" if settings.app_env != "production" else None,
        redoc_url=None,
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Accept", "Authorization"],
    )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(_request: Request, exc: RequestValidationError):
        errors = []
        for err in exc.errors():
            loc = ".".join(str(part) for part in err.get("loc", []) if part != "body")
            errors.append(
                {
                    "field": loc or "request",
                    "message": err.get("msg", "Invalid value."),
                }
            )
        return JSONResponse(
            status_code=422,
            content={
                "detail": errors[0]["message"] if errors else "Invalid request payload.",
                "code": "VALIDATION_ERROR",
                "errors": errors,
            },
        )

    @app.exception_handler(SQLAlchemyError)
    async def sqlalchemy_exception_handler(_request: Request, _exc: SQLAlchemyError):
        logger.exception("Database error encountered while processing request.")
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "detail": "A database error occurred. Please try again shortly.",
                "code": "DATABASE_ERROR",
            },
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(_request: Request, _exc: Exception):
        logger.exception("Unhandled internal error.")
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "detail": "An unexpected error occurred.",
                "code": "INTERNAL_ERROR",
            },
        )

    @app.get("/health", tags=["Health"])
    def health_check():
        try:
            engine = get_engine()
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return {"status": "ok", "service": "ascii-leaddesk-api", "database": "connected"}
        except Exception:
            logger.exception("Health check database probe failed.")
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={
                    "status": "degraded",
                    "service": "ascii-leaddesk-api",
                    "database": "unavailable",
                },
            )

    app.include_router(auth_router)
    app.include_router(leads_router, dependencies=[Depends(get_current_user)])
    app.include_router(ignore_list_router, dependencies=[Depends(get_current_user)])
    app.include_router(ai_calls_router)
    return app


app = create_app()
