import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.auth import (
    create_access_token,
    get_current_user,
    hash_otp,
    hash_password,
    verify_otp_hash,
    verify_password,
)
from app.database import get_db
from app.email_service import EmailDeliveryError, send_otp_email
from app.models import PasswordResetOTP, User
from app.utils import ensure_utc, utc_now

router = APIRouter(prefix="/api/auth", tags=["Auth"])


def _normalize_email(raw: str) -> str:
    return (raw or "").strip().lower()


def _validate_email_format(email: str) -> str:
    norm = _normalize_email(email)
    if "@" not in norm or "." not in norm.split("@")[-1] or len(norm) < 5:
        raise HTTPException(status_code=422, detail="Please enter a valid email address.")
    return norm


class RegisterIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=180)
    password: str = Field(..., min_length=6, max_length=128)


class LoginIn(BaseModel):
    email: str = Field(..., min_length=5, max_length=180)
    password: str = Field(..., min_length=1, max_length=128)


class ForgotPasswordIn(BaseModel):
    email: str = Field(..., min_length=5, max_length=180)


class ResetPasswordIn(BaseModel):
    email: str = Field(..., min_length=5, max_length=180)
    otp: str = Field(..., min_length=6, max_length=6)
    new_password: str = Field(..., min_length=6, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    email: str


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


@router.post("/register", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def register_user(payload: RegisterIn, db: Session = Depends(get_db)) -> AuthResponse:
    email = _validate_email_format(payload.email)
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(status_code=422, detail="Name must be at least 2 characters.")

    existing = db.scalars(select(User).where(User.email == email)).first()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists. Please log in.",
        )

    now = utc_now()
    user = User(
        name=name,
        email=email,
        password_hash=hash_password(payload.password),
        created_at=now,
        updated_at=now,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.email, user.name)
    return AuthResponse(access_token=token, user=UserOut.model_validate(user))


@router.post("/login", response_model=AuthResponse)
def login_user(payload: LoginIn, db: Session = Depends(get_db)) -> AuthResponse:
    email = _validate_email_format(payload.email)
    user = db.scalars(select(User).where(User.email == email)).first()
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )
    token = create_access_token(user.id, user.email, user.name)
    return AuthResponse(access_token=token, user=UserOut.model_validate(user))


@router.get("/me", response_model=UserOut)
def get_me(current_user: User = Depends(get_current_user)) -> UserOut:
    return UserOut.model_validate(current_user)


@router.post("/forgot-password")
def forgot_password(payload: ForgotPasswordIn, db: Session = Depends(get_db)) -> dict:
    email = _validate_email_format(payload.email)
    user = db.scalars(select(User).where(User.email == email)).first()
    if user is None:
        # Don't leak whether an email exists; return generic success message
        return {
            "sent": True,
            "message": "If an account exists for this email, a 6-digit OTP has been sent.",
        }

    # Invalidate previous unused OTPs for this email
    db.execute(
        update(PasswordResetOTP)
        .where(PasswordResetOTP.email == email, PasswordResetOTP.used == False)  # noqa: E712
        .values(used=True)
    )

    otp_code = f"{secrets.randbelow(1_000_000):06d}"
    now = utc_now()
    otp_row = PasswordResetOTP(
        email=email,
        otp_hash=hash_otp(email, otp_code),
        expires_at=now + timedelta(minutes=10),
        used=False,
        attempts=0,
        created_at=now,
    )
    db.add(otp_row)
    db.commit()

    try:
        send_otp_email(to_email=email, user_name=user.name, otp_code=otp_code)
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))

    return {
        "sent": True,
        "message": "A 6-digit OTP has been sent to your email. It expires in 10 minutes.",
    }


@router.post("/reset-password")
def reset_password(payload: ResetPasswordIn, db: Session = Depends(get_db)) -> dict:
    email = _validate_email_format(payload.email)
    otp_clean = payload.otp.strip()
    if not otp_clean.isdigit() or len(otp_clean) != 6:
        raise HTTPException(status_code=422, detail="OTP must be a 6-digit number.")

    otp_row = db.scalars(
        select(PasswordResetOTP)
        .where(PasswordResetOTP.email == email, PasswordResetOTP.used == False)  # noqa: E712
        .order_by(PasswordResetOTP.created_at.desc(), PasswordResetOTP.id.desc())
    ).first()

    if otp_row is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired OTP. Please request a new code.",
        )

    if ensure_utc(otp_row.expires_at) < utc_now():
        otp_row.used = True
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="OTP has expired. Please request a new code.",
        )

    if otp_row.attempts >= 5:
        otp_row.used = True
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Too many wrong attempts. Please request a new OTP.",
        )

    if not verify_otp_hash(email, otp_clean, otp_row.otp_hash):
        otp_row.attempts += 1
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Incorrect OTP. Please double-check your email and try again.",
        )

    user = db.scalars(select(User).where(User.email == email)).first()
    if user is None:
        raise HTTPException(status_code=404, detail="Account not found.")

    user.password_hash = hash_password(payload.new_password)
    user.updated_at = utc_now()
    otp_row.used = True
    db.commit()

    return {
        "reset": True,
        "message": "Password updated successfully. You can now log in.",
    }
