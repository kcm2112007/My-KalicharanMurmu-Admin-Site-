# Deployment & Email + Password Admin Setup Guide

This cyberpunk portfolio pairs static HTML5/CSS3/ES Modules (`index.html`, `memories/`, `journal/`, `admin/`) with a Node/Express backend (`server.ts`) enforcing **Email + Password (`bcrypt`) Administrator Authentication** with verified email password reset.

---

## 1. Backend Environment Variables

Administrator login remains **disabled (`503`)** until `ADMIN_EMAIL` is configured on the server host (AI Studio Secrets, Railway Variables, or a private `.env` file not committed to Git):

- **`ADMIN_EMAIL` (REQUIRED)**:
  - Your administrator login email address (e.g., `yourname@gmail.com`).
  - No hardcoded fallback email exists in the server code.
- **`ADMIN_PASSWORD_HASH` (Optional)**:
  - Pre-generated bcrypt password hash (`$2a$`, `$2b$`, or `$2y$`, cost >= 10).
  - If omitted, opening `/admin/` prompts once for **First-Run Password Setup** (verified against `ADMIN_EMAIL`), hashes your chosen password with `bcrypt` (`cost=12`), and locks setup permanently afterward in `server-data/admin-credentials.json`.
- **`ADMIN_SESSION_SECRET` (Recommended in production)**:
  - 32+ character secret used to sign `HttpOnly` session cookies.
- **Email Reset Transport (Required for Forgot Password links)**:
  - Configure **either** SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) **or** Resend (`RESEND_API_KEY`, `EMAIL_FROM`), plus `APP_URL` for reset links.
- **`ALLOWED_ORIGIN` (Optional)**:
  - Comma-separated trusted origins (e.g., `https://portfolio.example.com`).

---

## 2. Railway Persistent Volume & Startup

- `railway.json` runs `npm run build` and `npm start` (`tsx server.ts`) using `process.env.PORT` and `/api/health`.
- Mount a **Railway Persistent Volume** at `/app/server-data` so `admin-credentials.json`, `admin-workspace.json`, and `admin-audit.jsonl` persist across restarts.

---

## 3. Static Export Compatibility

- Public pages (`/`, `/memories/`, `/journal/`) remain 100% static-compatible via sanitized `/data/*.json` and read-only Firestore queries.
- Unpublished drafts (`published: false`, `status: "draft"`) remain isolated in `server-data/admin-workspace.json` and are stripped from `/data/*.json`.
- Formspree public contact submissions (`https://formspree.io/f/mvkodere`) work without backend dependencies.
