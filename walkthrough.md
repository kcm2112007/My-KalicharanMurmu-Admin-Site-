# Security & Authentication Summary

The admin authentication system has been replaced with a traditional **Email + Password** authentication flow backed by `server/app.ts`. Google Sign-In, Google OAuth, TOTP authenticator prompts, QR enrollment, and recovery codes have been removed.

## Safeguards Implemented

- **Bcrypt Password Storage**: Administrator passwords are hashed with `bcryptjs` (cost 12) and verified with timing-safe comparisons. Plaintext passwords are never stored or logged.
- **Fail-Closed Environment Configuration**: Server authentication returns `503` if `ADMIN_EMAIL` is unset or if `ADMIN_PASSWORD_HASH` contains an invalid hash format. No hardcoded admin credentials exist in frontend or backend code.
- **First-Run Claim & Atomic Lock**: When `ADMIN_EMAIL` is configured without `ADMIN_PASSWORD_HASH`, the first-run setup endpoint accepts the configured administrator email once, stores the bcrypt hash in `server-data/admin-credentials.json` (`0600` permissions), and rejects subsequent setup requests with `409`.
- **Rate Limiting & Temporary Lockout**: Sign-in enforces IP rate limits, progressive delays on failed attempts, and a 15-minute temporary lockout (`429` with `Retry-After`) after 5 consecutive failures. Wrong-email checks execute a constant-time dummy bcrypt comparison and return generic `401` errors to prevent account enumeration.
- **Verified Email Password Reset**: Forgot-password requests require configured SMTP (`nodemailer`) or Resend (`RESEND_API_KEY`) delivery, store single-use 32-byte tokens strictly as SHA-256 hashes with a 15-minute expiration, and revoke all active sessions upon completion.
- **Session Cookies, CSRF & Data Isolation**: Authenticated sessions use HMAC-signed `HttpOnly` cookies (`SameSite=Lax` on HTTP / `SameSite=None; Secure; Partitioned` over HTTPS) paired with per-session CSRF tokens and Origin validation on state-changing requests. Private drafts remain isolated in `server-data/` (`403` blocked over HTTP).
