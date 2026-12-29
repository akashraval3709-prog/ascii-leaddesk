import json
import logging
import urllib.error
import urllib.request

from app.config import get_settings

logger = logging.getLogger("ascii_leaddesk.email")


class EmailDeliveryError(Exception):
    """Raised when OTP email delivery fails or no email provider is configured."""


def send_otp_email(to_email: str, user_name: str, otp_code: str) -> None:
    """Send a 6-digit password reset OTP via Resend or Brevo HTTPS API."""
    settings = get_settings()
    subject = f"{otp_code} is your ASCII LeadDesk Password Reset OTP"
    html_body = (
        f"<div style='font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;"
        f"border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;'>"
        f"<h2 style='margin:0 0 8px;font-size:18px;'>ASCII LeadDesk</h2>"
        f"<p style='margin:0 0 16px;font-size:14px;color:#475569;'>Hi {user_name or 'there'},</p>"
        f"<p style='margin:0 0 12px;font-size:14px;'>Use this 6-digit OTP to reset your password. "
        f"It expires in <strong>10 minutes</strong>.</p>"
        f"<div style='font-size:28px;font-weight:700;letter-spacing:6px;text-align:center;"
        f"padding:14px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;margin:16px 0;'>"
        f"{otp_code}</div>"
        f"<p style='margin:16px 0 0;font-size:12px;color:#64748b;'>If you did not request this, "
        f"you can safely ignore this email.</p></div>"
    )
    text_body = (
        f"Hi {user_name or 'there'},\n\n"
        f"Your ASCII LeadDesk password reset OTP is: {otp_code}\n"
        f"This code expires in 10 minutes.\n\n"
        f"If you did not request this, ignore this email."
    )

    if settings.resend_api_key:
        payload = {
            "from": settings.email_from,
            "to": [to_email],
            "subject": subject,
            "html": html_body,
            "text": text_body,
        }
        req = urllib.request.Request(
            "https://api.resend.com/emails",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {settings.resend_api_key}",
                "Content-Type": "application/json",
                "User-Agent": "ASCII-LeadDesk/1.0",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                if 200 <= resp.status < 300:
                    return
                raise EmailDeliveryError(f"Email provider returned HTTP {resp.status}.")
        except urllib.error.HTTPError as exc:
            body = exc.read().decode(errors="ignore")[:240]
            logger.error("Resend OTP delivery failed (%s): %s", exc.code, body)
            raise EmailDeliveryError("Could not send OTP email right now. Please try again.")
        except Exception as exc:
            logger.exception("Resend OTP network error: %s", exc)
            raise EmailDeliveryError("Could not reach email service. Please try again.")

    if settings.brevo_api_key:
        sender_email = settings.email_from
        sender_name = "ASCII LeadDesk"
        if "<" in sender_email and ">" in sender_email:
            parts = sender_email.split("<", 1)
            sender_name = parts[0].strip() or sender_name
            sender_email = parts[1].rstrip(">").strip()
        payload = {
            "sender": {"name": sender_name, "email": sender_email},
            "to": [{"email": to_email, "name": user_name or to_email}],
            "subject": subject,
            "htmlContent": html_body,
            "textContent": text_body,
        }
        req = urllib.request.Request(
            "https://api.brevo.com/v3/smtp/email",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "api-key": settings.brevo_api_key,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                if 200 <= resp.status < 300:
                    return
                raise EmailDeliveryError(f"Email provider returned HTTP {resp.status}.")
        except urllib.error.HTTPError as exc:
            body = exc.read().decode(errors="ignore")[:240]
            logger.error("Brevo OTP delivery failed (%s): %s", exc.code, body)
            raise EmailDeliveryError("Could not send OTP email right now. Please try again.")
        except Exception as exc:
            logger.exception("Brevo OTP network error: %s", exc)
            raise EmailDeliveryError("Could not reach email service. Please try again.")

    if settings.app_env != "production":
        logger.warning("[DEV ONLY] No RESEND_API_KEY/BREVO_API_KEY set. OTP for %s is %s", to_email, otp_code)
        return

    raise EmailDeliveryError(
        "Email OTP service is not configured on the server yet (add RESEND_API_KEY or BREVO_API_KEY in Render)."
    )
