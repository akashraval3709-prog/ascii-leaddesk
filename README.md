# ASCII LeadDesk — ASCII WEB STUDIO CRM & Follow-Up Tracker

Production-grade, mobile-first CRM & Follow-Up Tracker built for **ASCII WEB STUDIO** to replace paper notebooks for client outreach.

- **No Login Wall:** Opens straight into the **Due Today / Overdue** dashboard.
- **Fast Mobile Workflow:** Add/edit leads in under 20 seconds, 1-tap `tel:` call & `wa.me` WhatsApp templates, quick follow-up chips (`Tomorrow 10 AM`, `+2 Days`, `+3 Days`, `+1 Week`), and repeat Call History tracking.
- **Resilient & Installable:** PWA-ready (`manifest.webmanifest`, app icons, service worker), `localStorage` draft & offline mutation queue, browser reminder notifications, and CSV export.

---

## Recommended GitHub Repository Name

Create your GitHub repository with:
- **Repository name:** `ascii-leaddesk`

---

## Project Structure

```text
ASCII-TOOL/
├── render.yaml                  # Render Blueprint for FastAPI backend
├── backend/
│   ├── .env.example             # TiDB Cloud + CORS env template
│   ├── requirements.txt
│   ├── init_db.py               # Standalone schema init (+ --seed option)
│   ├── seed.py                  # Sample ASCII WEB STUDIO leads & call logs
│   ├── app/
│   │   ├── config.py
│   │   ├── database.py          # SQLAlchemy + PyMySQL + TiDB TLS setup
│   │   ├── models.py            # Lead & CallLog models + indexes
│   │   ├── schemas.py           # Pydantic v2 validation & phone matching
│   │   ├── utils.py
│   │   ├── main.py              # FastAPI app, strict CORS, safe error handlers
│   │   └── routers/leads.py     # REST endpoints + CSV streaming export
│   └── tests/test_api.py
└── frontend/
    ├── .env.example             # VITE_API_BASE_URL template
    ├── package.json
    ├── vite.config.ts
    ├── wrangler.jsonc           # Optional Cloudflare Workers Static Assets config
    ├── public/
    │   ├── manifest.webmanifest
    │   ├── sw.js
    │   ├── _redirects           # Cloudflare Pages SPA routing
    │   ├── _headers             # Security & SW cache headers
    │   └── icons/
    └── src/
```

---

## 1. Database Setup (TiDB Cloud Serverless)

1. Go to [TiDB Cloud](https://tidbcloud.com/) and create a **Serverless** cluster.
2. Create a database named `ascii_leaddesk` (or use `test` / your preferred database name).
3. Copy your connection parameters from **Connect → SQLAlchemy / PyMySQL** and format `DATABASE_URL` as:

```env
DATABASE_URL=mysql+pymysql://<TIDB_USER>:<TIDB_PASSWORD>@gateway01.<region>.prod.aws.tidbcloud.com:4000/ascii_leaddesk
```

> **Note:** TLS/SSL is enabled automatically using the `certifi` CA bundle in `backend/app/database.py`. Never hardcode credentials in code or commit `.env`.

---

## 2. Local Development

### Backend (FastAPI)

```bash
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Edit backend/.env with your TiDB DATABASE_URL (or sqlite:///./dev.sqlite3 for quick local testing)

# Create tables & insert 7 sample ASCII WEB STUDIO leads
python init_db.py --seed

# Start API server
uvicorn app.main:app --reload --port 8000
```

### Frontend (Vite + React + Tailwind)

```bash
cd frontend
npm install
cp .env.example .env
# Ensure VITE_API_BASE_URL=http://localhost:8000
npm run dev
```

Open `http://localhost:5173`.

---

## 3. Deploy to Production

### Step A: Push to GitHub (`ascii-leaddesk`)

```bash
cd d:\ASCII-TOOL
git init
git add .
git commit -m "Initial commit: ASCII LeadDesk CRM"
git branch -M main
git remote add origin https://github.com/<YOUR_USERNAME>/ascii-leaddesk.git
git push -u origin main
```

### Step B: Deploy Backend on Render

1. In [Render Dashboard](https://dashboard.render.com/), click **New → Web Service** (or **New → Blueprint** using `render.yaml`).
2. Connect your `ascii-leaddesk` GitHub repository and set:
   - **Root Directory:** `backend`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path:** `/health`
3. Add **Environment Variables**:
   - `DATABASE_URL` = your TiDB Cloud Serverless `mysql+pymysql://...` connection string
   - `ALLOWED_ORIGINS` = `https://<your-cloudflare-pages-domain>.pages.dev` (add custom domain too, comma-separated, no trailing slash)
   - `APP_ENV` = `production`
   - `AUTO_CREATE_TABLES` = `true`
   - `DB_SSL_DISABLED` = `false`
4. After first deploy, optionally run `python seed.py` once from the Render Shell if you want sample leads in TiDB.
5. Note your Render backend URL, e.g. `https://ascii-leaddesk-api.onrender.com`.

### Step C: Deploy Frontend on Cloudflare Pages

1. In [Cloudflare Dashboard](https://dash.cloudflare.com/), go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Select your `ascii-leaddesk` repository and configure:
   - **Root directory:** `frontend`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Add **Environment Variable** (Production & Preview):
   - `VITE_API_BASE_URL` = `https://ascii-leaddesk-api.onrender.com` (your Render URL, no trailing slash)
4. Deploy!
5. Copy your Cloudflare Pages URL (e.g. `https://ascii-leaddesk.pages.dev`) and verify it is listed in Render's `ALLOWED_ORIGINS` env var.

*(Alternative CLI deploy with Wrangler: `cd frontend && npm run build && npx wrangler pages deploy dist --project-name ascii-leaddesk`)*

---

## 4. API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service + TiDB database connectivity probe |
| `GET` | `/api/leads` | List leads (`status`, `search`, `due_today`, `overdue`, `upcoming`, `tz_offset_minutes`) |
| `GET` | `/api/leads/check-phone` | Duplicate phone warning check (`phone`, `exclude_id`) |
| `POST` | `/api/leads` | Create lead (`409 DUPLICATE_PHONE` unless `allow_duplicate: true`) |
| `GET` | `/api/leads/{id}` | Get lead with full `call_logs` |
| `PATCH` | `/api/leads/{id}` | Partial update lead fields |
| `DELETE` | `/api/leads/{id}` | Delete lead and cascaded call logs |
| `POST` | `/api/leads/{id}/calls` | Append call log & optionally update `status` / `next_follow_up_at` |
| `GET` | `/api/leads/export` | Stream UTF-8 CSV download |

---

## 5. Wrapping with Capacitor (Optional Mobile APK/IPA)

The frontend uses `base: "./"` and mobile safe-area insets:

```bash
cd frontend
npm run build
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "ASCII LeadDesk" "com.asciiwebstudio.leaddesk" --web-dir dist
npx cap add android
npx cap sync
```
