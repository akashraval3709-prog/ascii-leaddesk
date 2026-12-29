import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Configure isolated SQLite test DB before importing app modules
TEST_DB_PATH = Path(__file__).resolve().parent / "test_leaddesk.sqlite3"
os.environ["DATABASE_URL"] = f"sqlite:///{TEST_DB_PATH.as_posix()}"
os.environ["ALLOWED_ORIGINS"] = "http://localhost:5173"
os.environ["APP_ENV"] = "test"

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient  # noqa: E402

from app.database import Base, get_engine  # noqa: E402
from app.main import create_app  # noqa: E402


def setup_clean_app() -> TestClient:
    engine = get_engine()
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    client = TestClient(create_app())
    reg = client.post(
        "/api/auth/register",
        json={"name": "Akash Tester", "email": "akash@test.local", "password": "Password123!"},
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client


def test_auth_register_login_and_otp_reset():
    engine = get_engine()
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    import app.routers.auth as auth_router

    captured = {}
    orig_send = auth_router.send_otp_email

    def fake_send_otp(to_email: str, user_name: str, otp_code: str) -> None:
        captured["email"] = to_email
        captured["otp"] = otp_code

    auth_router.send_otp_email = fake_send_otp
    try:
        with TestClient(create_app()) as client:
            # Unauthenticated access blocked
            assert client.get("/api/leads").status_code == 401
            # Public health & app-version remain accessible
            assert client.get("/health").status_code == 200

            # Register
            r = client.post(
                "/api/auth/register",
                json={"name": "Devid Patel", "email": "Devid@Example.com", "password": "oldpassword"},
            )
            assert r.status_code == 201
            token = r.json()["access_token"]
            assert r.json()["user"]["email"] == "devid@example.com"

            # Duplicate email blocked
            r_dup = client.post(
                "/api/auth/register",
                json={"name": "Devid 2", "email": "devid@example.com", "password": "oldpassword"},
            )
            assert r_dup.status_code == 409

            # Wrong password blocked
            assert client.post(
                "/api/auth/login",
                json={"email": "devid@example.com", "password": "wrong"},
            ).status_code == 401

            # /me with token
            me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
            assert me.status_code == 200
            assert me.json()["name"] == "Devid Patel"

            # Forgot password -> OTP
            fp = client.post("/api/auth/forgot-password", json={"email": "devid@example.com"})
            assert fp.status_code == 200
            assert len(captured["otp"]) == 6

            # Wrong OTP fails
            assert client.post(
                "/api/auth/reset-password",
                json={"email": "devid@example.com", "otp": "000000", "new_password": "newpassword123"},
            ).status_code == 400

            # Correct OTP resets password
            rp = client.post(
                "/api/auth/reset-password",
                json={"email": "devid@example.com", "otp": captured["otp"], "new_password": "newpassword123"},
            )
            assert rp.status_code == 200

            # Old password fails, new password succeeds
            assert client.post(
                "/api/auth/login",
                json={"email": "devid@example.com", "password": "oldpassword"},
            ).status_code == 401
            ok_login = client.post(
                "/api/auth/login",
                json={"email": "devid@example.com", "password": "newpassword123"},
            )
            assert ok_login.status_code == 200
    finally:
        auth_router.send_otp_email = orig_send


def test_health_and_crud_flow():
    with setup_clean_app() as client:
        # 1. Health check
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["database"] == "connected"

        # 2. Create lead
        now = datetime.now(timezone.utc)
        create_resp = client.post(
            "/api/leads",
            json={
                "business_name": "Orion Dental Care",
                "contact_person": "Dr. Kavya",
                "phone": "+91 98765 43210",
                "whatsapp_same_as_phone": True,
                "status": "New",
                "summary": "Needs clinic website",
                "next_follow_up_at": (now - timedelta(hours=2)).isoformat(),
            },
        )
        assert create_resp.status_code == 201
        lead = create_resp.json()
        assert lead["business_name"] == "Orion Dental Care"
        assert lead["whatsapp_number"] == "+91 98765 43210"
        lead_id = lead["id"]

        # 3. Duplicate phone check & 409 warning
        dup_check = client.get("/api/leads/check-phone", params={"phone": "9876543210"})
        assert dup_check.status_code == 200
        assert dup_check.json()["exists"] is True

        dup_create = client.post(
            "/api/leads",
            json={
                "business_name": "Orion Dental Branch 2",
                "phone": "09876543210",
                "whatsapp_same_as_phone": True,
                "status": "New",
            },
        )
        assert dup_create.status_code == 409
        assert dup_create.json()["code"] == "DUPLICATE_PHONE"

        # 4. Override duplicate
        dup_override = client.post(
            "/api/leads",
            json={
                "business_name": "Orion Dental Branch 2",
                "phone": "09876543210",
                "whatsapp_same_as_phone": True,
                "status": "Interested",
                "allow_duplicate": True,
                "next_follow_up_at": (now + timedelta(days=2)).isoformat(),
            },
        )
        assert dup_override.status_code == 201
        assert dup_override.json()["duplicate_warning"] is not None

        # 5. Log call + update status & follow-up
        call_resp = client.post(
            f"/api/leads/{lead_id}/calls",
            json={
                "outcome": "Connected",
                "note": "Discussed pricing; send proposal tomorrow.",
                "status": "Follow-Up",
                "next_follow_up_at": (now + timedelta(days=1)).isoformat(),
            },
        )
        assert call_resp.status_code == 201
        call_data = call_resp.json()
        assert call_data["call_log"]["outcome"] == "Connected"
        assert call_data["lead"]["status"] == "Follow-Up"
        assert len(call_data["lead"]["call_logs"]) == 1

        # 6. Filters: search, status, upcoming
        search_resp = client.get("/api/leads", params={"search": "Kavya"})
        assert search_resp.status_code == 200
        assert len(search_resp.json()) == 1

        upcoming_resp = client.get("/api/leads", params={"upcoming": True})
        assert upcoming_resp.status_code == 200
        assert len(upcoming_resp.json()) == 2

        # 7. Patch lead
        patch_resp = client.patch(
            f"/api/leads/{lead_id}",
            json={"status": "Converted", "next_follow_up_at": None},
        )
        assert patch_resp.status_code == 200
        assert patch_resp.json()["status"] == "Converted"
        assert patch_resp.json()["next_follow_up_at"] is None

        # 8. Export CSV
        csv_resp = client.get("/api/leads/export")
        assert csv_resp.status_code == 200
        assert "text/csv" in csv_resp.headers["content-type"]
        assert "Orion Dental Care" in csv_resp.text

        # 9. Delete lead
        del_resp = client.delete(f"/api/leads/{lead_id}")
        assert del_resp.status_code == 204
        assert client.get(f"/api/leads/{lead_id}").status_code == 404


def test_validation_and_cors():
    with setup_clean_app() as client:
        bad_resp = client.post(
            "/api/leads",
            json={"business_name": "   ", "phone": "123"},
        )
        assert bad_resp.status_code == 422
        assert bad_resp.json()["code"] == "VALIDATION_ERROR"

        cors_resp = client.options(
            "/api/leads",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert cors_resp.status_code == 200
        assert cors_resp.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_seed_script():
    from seed import seed_sample_leads

    with setup_clean_app() as client:
        count = seed_sample_leads()
        assert count == 7
        resp = client.get("/api/leads")
        assert resp.status_code == 200
        assert len(resp.json()) == 7


def test_ignore_list_and_ai_audio_flow(monkeypatch=None):
    from app.routers import ai_calls

    with setup_clean_app() as client:
        # Bulk import contacts into Ignore List
        bulk_resp = client.post(
            "/api/ignore-list/bulk",
            json={
                "items": [
                    {"phone": "+91 98000 11111", "label": "Team Devid", "source": "contacts_import"},
                    {"phone": "9800011111", "label": "Duplicate Normalized", "source": "contacts_import"},
                    {"phone": "+91 98000 22222", "label": "Brother", "source": "contacts_import"},
                ]
            },
        )
        assert bulk_resp.status_code == 200
        assert bulk_resp.json()["added"] == 2

        list_resp = client.get("/api/ignore-list")
        assert list_resp.status_code == 200
        assert len(list_resp.json()) == 2

        # Delete by phone
        del_resp = client.delete("/api/ignore-list/by-phone", params={"phone": "9800022222"})
        assert del_resp.status_code == 204

        # Mock Gemini analysis & translation
        orig_fn = ai_calls._run_gemini_audio_analysis
        orig_tr = ai_calls._translate_texts_sync

        def fake_gemini(**_kwargs):
            return {
                "is_business_call": True,
                "business_name": "Sunrise Bakery",
                "contact_person": "Mahesh",
                "phone": "+91 97777 88888",
                "summary": "Needs e-commerce cake ordering website. Budget 25k.",
                "summary_gu": "ક્લાયન્ટને 25 હજારના બજેટમાં કેક ઓર્ડરિંગ વેબસાઈટ બનાવવી છે.",
                "call_note": "Initial call; send portfolio & quote.",
                "call_note_gu": "પહેલો કોલ; પોર્ટફોલિયો અને કોટેશન મોકલવું.",
                "call_outcome": "Connected",
                "status": "Interested",
                "next_follow_up_iso": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
                "transcript": "Client wants an online ordering website for Sunrise Bakery.",
                "transcript_gu": "ક્લાયન્ટને સનરાઈઝ બેકરી માટે ઓનલાઈન ઓર્ડરિંગ વેબસાઈટ જોઈએ છે.",
            }

        def fake_translate(texts, target_lang):
            return [f"[{target_lang}] {t}" for t in texts]

        ai_calls._run_gemini_audio_analysis = fake_gemini
        ai_calls._translate_texts_sync = fake_translate
        try:
            ai_resp = client.post(
                "/api/ai/analyze-audio",
                data={
                    "phone": "+91 97777 88888",
                    "duration_seconds": "95",
                    "auto_save": "true",
                },
                files={"audio": ("sunrise.m4a", b"FAKE_M4A_BYTES", "audio/m4a")},
            )
            assert ai_resp.status_code == 200
            body = ai_resp.json()
            assert body["is_business_call"] is True
            assert body["saved_lead"]["business_name"] == "Sunrise Bakery"
            assert "વેબસાઈટ" in body["summary_gu"]
            rec_id = body["recording_id"]
            assert rec_id is not None

            # Stream stored recording
            play_resp = client.get(f"/api/recordings/{rec_id}")
            assert play_resp.status_code == 200
            assert play_resp.content == b"FAKE_M4A_BYTES"

            # Stats & purge
            stats = client.get("/api/recordings/stats").json()
            assert stats["count"] == 1
            purge = client.delete("/api/recordings").json()
            assert purge["purged"] == 1
            assert client.get(f"/api/recordings/{rec_id}").status_code == 404

            # Async background AI job flow (/api/ai/jobs -> poll GET /api/ai/jobs/{id})
            import time

            job_resp = client.post(
                "/api/ai/jobs",
                data={"phone": "+91 97777 88888", "duration_seconds": "120", "auto_save": "true"},
                files={"audio": ("long_call.m4a", b"FAKE_LONG_AUDIO", "audio/m4a")},
            )
            assert job_resp.status_code == 202
            job_id = job_resp.json()["job_id"]
            job_data = None
            for _ in range(25):
                poll = client.get(f"/api/ai/jobs/{job_id}")
                assert poll.status_code == 200
                job_data = poll.json()
                if job_data["status"] in ("completed", "failed"):
                    break
                time.sleep(0.1)
            assert job_data is not None and job_data["status"] == "completed", job_data
            assert job_data["progress_pct"] == 100
            assert job_data["result"]["saved_lead"]["business_name"] == "Sunrise Bakery"
            assert len(job_data["result"]["saved_lead"]["call_logs"]) == 2
            assert "વેબસાઈટ" in job_data["result"]["summary_gu"]

            # Filename contact matching when caller phone & spoken name are empty
            def fake_gemini_no_phone(**_kwargs):
                return {
                    "is_business_call": True,
                    "business_name": "",
                    "contact_person": "",
                    "phone": "",
                    "summary": "Follow up discussion.",
                    "summary_gu": "ફોલો-અપ વિશે વાતચીત થઈ.",
                    "call_note": "Discussed details.",
                    "call_note_gu": "વિગતોની ચર્ચા કરી.",
                    "call_outcome": "Connected",
                    "status": "Interested",
                    "next_follow_up_iso": "",
                    "transcript": "Follow up call.",
                    "transcript_gu": "ફોલો-અપ કોલ.",
                }

            ai_calls._run_gemini_audio_analysis = fake_gemini_no_phone
            fn_resp = client.post(
                "/api/ai/analyze-audio",
                data={"auto_save": "false"},
                files={"audio": ("Sunrise Bakery-2612261400.m4a", b"FAKE_BYTES", "audio/m4a")},
            )
            assert fn_resp.status_code == 200
            fn_body = fn_resp.json()
            assert fn_body["matched_lead"]["business_name"] == "Sunrise Bakery"
            assert "97777" in (fn_body["phone"] or "")

            # Translation endpoint
            tr_resp = client.post(
                "/api/ai/translate",
                json={"texts": ["Needs website", "Call tomorrow"], "target_lang": "gu"},
            )
            assert tr_resp.status_code == 200
            assert tr_resp.json()["translations"] == ["[gu] Needs website", "[gu] Call tomorrow"]
        finally:
            ai_calls._run_gemini_audio_analysis = orig_fn
            ai_calls._translate_texts_sync = orig_tr

