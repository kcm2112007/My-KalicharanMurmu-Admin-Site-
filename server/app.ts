import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import fs from 'fs';
import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const SESSION_COOKIE_NAME = 'portfolio_admin_session';
const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const BCRYPT_COST = 12;
const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_JSON_BODY = '2mb';
const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;
const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes lockout after 5 consecutive failures
const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;

// Precomputed valid bcrypt hash used strictly for constant-time compare when email does not match
const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO5N8M4d4R7z8iQ9Q1mK2V3wX4yZ5aB6e';

export interface SessionRecord {
  jti: string;
  email: string;
  name: string;
  csrfToken: string;
  issuedAt: number;
  expiresAt: number;
  uaSummary: string;
  ipHash: string;
}

interface AdminCredentialsStore {
  version: number;
  adminEmail: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
}

interface PasswordResetTokenStore {
  version: number;
  adminEmail: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: number;
}

interface SecurityEvent {
  id: string;
  timestamp: string;
  type: string;
  outcome: 'allowed' | 'blocked';
  detail: string;
  ipHash: string;
}

interface AdminWorkspaceStore {
  projects?: any[];
  memories?: { categories?: string[]; items?: any[] };
  journal?: { categories?: string[]; items?: any[] };
  updatedAt?: string;
}

interface FailureTracker {
  consecutiveFailures: number;
  lockedUntil: number;
  lastFailureAt: number;
}

export type ResetEmailSender = (payload: {
  to: string;
  resetUrl: string;
  expiresMinutes: number;
}) => Promise<void>;

export interface PortfolioAppOptions {
  serverDataDir?: string;
  adminEmailOverride?: string;
  adminPasswordHashOverride?: string;
  sessionSecret?: string;
  sessionTtlMs?: number;
  failureDelayBaseMs?: number;
  nowFn?: () => number;
  sendResetEmail?: ResetEmailSender;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || req.socket.remoteAddress || 'unknown';
}

function hashIp(ip: string): string {
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 12);
}

function isRequestHttps(req: Request): boolean {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        result[k] = decodeURIComponent(v);
      } catch {
        result[k] = v;
      }
    }
  }
  return result;
}

function sanitizeJsonRecord(input: any): any {
  if (Array.isArray(input)) {
    return input.map(sanitizeJsonRecord);
  }
  if (input && typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = sanitizeJsonRecord(v);
    }
    return out;
  }
  return input;
}

function detectRasterMagicBytes(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function normalizeBcryptHash(hash: string): string {
  const trimmed = String(hash || '').trim();
  if (trimmed.startsWith('$2y$')) {
    return `$2a$${trimmed.slice(4)}`;
  }
  return trimmed;
}

function isValidBcryptHash(hash: string): boolean {
  return BCRYPT_HASH_REGEX.test(String(hash || '').trim());
}

function constantTimeEmailMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function validatePasswordStrength(password: string): { ok: boolean; error?: string } {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.` };
  }
  if (/^(.)\1+$/.test(password)) {
    return { ok: false, error: 'Password cannot consist of a single repeated character.' };
  }
  return { ok: true };
}

export function createPortfolioApp(options: PortfolioAppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  const serverDataDir = options.serverDataDir
    ? path.resolve(options.serverDataDir)
    : path.resolve(PROJECT_ROOT, 'server-data');
  const credentialsFile = path.join(serverDataDir, 'admin-credentials.json');
  const resetTokenFile = path.join(serverDataDir, 'admin-reset-token.json');
  const workspaceFile = path.join(serverDataDir, 'admin-workspace.json');
  const auditFile = path.join(serverDataDir, 'admin-audit.jsonl');

  const nowFn = options.nowFn || (() => Date.now());
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const failureDelayBaseMs = options.failureDelayBaseMs ?? 450;

  const sessionSigningKey =
    options.sessionSecret ||
    process.env.ADMIN_SESSION_SECRET ||
    process.env.SESSION_SECRET ||
    crypto.randomBytes(32).toString('hex');

  const activeSessions = new Map<string, SessionRecord>();
  const revokedJtis = new Set<string>();
  const securityEvents: SecurityEvent[] = [];
  const rateBuckets = new Map<string, number[]>();
  const loginFailureTrackers = new Map<string, FailureTracker>();

  function ensureServerDataDir() {
    if (!fs.existsSync(serverDataDir)) {
      fs.mkdirSync(serverDataDir, { recursive: true, mode: 0o700 });
    }
  }

  function loadPersistedAuditEvents() {
    try {
      if (!fs.existsSync(auditFile)) return;
      const lines = fs
        .readFileSync(auditFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(-60);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed?.id && parsed?.type && parsed?.timestamp) {
            securityEvents.push(parsed);
          }
        } catch {}
      }
    } catch {}
  }

  loadPersistedAuditEvents();

  function recordSecurityEvent(
    type: string,
    outcome: 'allowed' | 'blocked',
    detail: string,
    req: Request
  ) {
    const entry: SecurityEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date(nowFn()).toISOString(),
      type,
      outcome,
      detail: detail.slice(0, 240),
      ipHash: hashIp(getClientIp(req)),
    };
    securityEvents.unshift(entry);
    if (securityEvents.length > 60) {
      securityEvents.length = 60;
    }
    try {
      ensureServerDataDir();
      fs.appendFileSync(auditFile, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch {}
  }

  function getConfiguredAdminEmail(): {
    email: string;
    invalid: boolean;
    source: 'env' | 'override' | 'unconfigured';
  } {
    const isOverride = options.adminEmailOverride !== undefined;
    const raw = isOverride
      ? String(options.adminEmailOverride || '').trim()
      : String(process.env.ADMIN_EMAIL || '').trim();

    if (!raw) {
      return { email: '', invalid: false, source: 'unconfigured' };
    }

    // Single configured administrator email (if comma-separated env accidentally passed, take first or validate single)
    const candidate = raw.split(',')[0].trim().toLowerCase();
    const isPlaceholder =
      candidate.includes('your_') || (!isOverride && candidate.endsWith('@example.com'));

    if (!EMAIL_FORMAT_REGEX.test(candidate) || isPlaceholder) {
      return { email: '', invalid: true, source: 'unconfigured' };
    }

    return {
      email: candidate,
      invalid: false,
      source: isOverride ? 'override' : 'env',
    };
  }

  function readCredentialsStore(): AdminCredentialsStore | null {
    try {
      if (!fs.existsSync(credentialsFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(credentialsFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed as AdminCredentialsStore;
    } catch {
      return null;
    }
  }

  function writeCredentialsStore(store: AdminCredentialsStore) {
    ensureServerDataDir();
    fs.writeFileSync(credentialsFile, JSON.stringify(store, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  function readResetTokenStore(): PasswordResetTokenStore | null {
    try {
      if (!fs.existsSync(resetTokenFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(resetTokenFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed as PasswordResetTokenStore;
    } catch {
      return null;
    }
  }

  function writeResetTokenStore(store: PasswordResetTokenStore) {
    ensureServerDataDir();
    fs.writeFileSync(resetTokenFile, JSON.stringify(store, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  function deleteResetTokenStore() {
    try {
      if (fs.existsSync(resetTokenFile)) {
        fs.unlinkSync(resetTokenFile);
      }
    } catch {}
  }

  function getActivePasswordConfig(): {
    configured: boolean;
    invalidEnvHash: boolean;
    setupRequired: boolean;
    hash: string;
    source: 'env' | 'credentials-store' | 'unclaimed';
  } {
    const adminCfg = getConfiguredAdminEmail();
    const hasEnvOverride = options.adminPasswordHashOverride !== undefined;
    const envRaw = hasEnvOverride
      ? String(options.adminPasswordHashOverride || '').trim()
      : String(process.env.ADMIN_PASSWORD_HASH || '').trim();

    if (envRaw) {
      const normalized = normalizeBcryptHash(envRaw);
      if (!isValidBcryptHash(normalized)) {
        return {
          configured: false,
          invalidEnvHash: true,
          setupRequired: false,
          hash: '',
          source: 'env',
        };
      }
      return {
        configured: true,
        invalidEnvHash: false,
        setupRequired: false,
        hash: normalized,
        source: 'env',
      };
    }

    const stored = readCredentialsStore();
    if (
      stored &&
      stored.adminEmail &&
      adminCfg.email &&
      stored.adminEmail.toLowerCase() === adminCfg.email &&
      isValidBcryptHash(normalizeBcryptHash(stored.passwordHash))
    ) {
      return {
        configured: true,
        invalidEnvHash: false,
        setupRequired: false,
        hash: normalizeBcryptHash(stored.passwordHash),
        source: 'credentials-store',
      };
    }

    return {
      configured: false,
      invalidEnvHash: false,
      setupRequired: Boolean(adminCfg.email),
      hash: '',
      source: 'unclaimed',
    };
  }

  function isResetEmailTransportConfigured(): boolean {
    if (options.sendResetEmail) return true;
    if (String(process.env.RESEND_API_KEY || '').trim()) return true;
    return Boolean(
      String(process.env.SMTP_HOST || '').trim() &&
        String(process.env.SMTP_USER || '').trim() &&
        String(process.env.SMTP_PASS || '').trim()
    );
  }

  function getBackendReadiness() {
    const adminCfg = getConfiguredAdminEmail();
    const pwCfg = getActivePasswordConfig();
    const envSessionSecret = String(
      options.sessionSecret ?? process.env.ADMIN_SESSION_SECRET ?? process.env.SESSION_SECRET ?? ''
    ).trim();
    const sessionSecretValid = !envSessionSecret || envSessionSecret.length >= 32;

    const missingConfig: string[] = [];
    const invalidConfig: string[] = [];

    if (!adminCfg.email) {
      if (adminCfg.invalid) {
        invalidConfig.push('ADMIN_EMAIL');
      } else {
        missingConfig.push('ADMIN_EMAIL');
      }
    }

    if (pwCfg.invalidEnvHash) {
      invalidConfig.push('ADMIN_PASSWORD_HASH');
    }

    if (!sessionSecretValid) {
      invalidConfig.push('ADMIN_SESSION_SECRET');
    }

    const backendReady = missingConfig.length === 0 && invalidConfig.length === 0;
    return {
      backendReady,
      adminEmailConfigured: Boolean(adminCfg.email),
      adminAllowlistSource: adminCfg.source,
      setupRequired: backendReady && pwCfg.setupRequired,
      passwordSource: pwCfg.source,
      passwordResetEmailConfigured: isResetEmailTransportConfigured(),
      sessionSecretConfigured: Boolean(envSessionSecret && sessionSecretValid),
      missingConfig,
      invalidConfig,
    };
  }

  async function dispatchPasswordResetEmail({
    to,
    resetUrl,
    expiresMinutes,
  }: {
    to: string;
    resetUrl: string;
    expiresMinutes: number;
  }): Promise<void> {
    if (options.sendResetEmail) {
      await options.sendResetEmail({ to, resetUrl, expiresMinutes });
      return;
    }

    const resendApiKey = String(process.env.RESEND_API_KEY || '').trim();
    const smtpHost = String(process.env.SMTP_HOST || '').trim();
    const smtpUser = String(process.env.SMTP_USER || '').trim();
    const smtpPass = String(process.env.SMTP_PASS || '').trim();
    const subject = 'Portfolio Admin Password Reset Verification';
    const textBody = [
      'A password reset was requested for your Portfolio Control System administrator account.',
      '',
      `Open this single-use verification link within ${expiresMinutes} minutes to set a new password:`,
      resetUrl,
      '',
      'If you did not request this reset, you can safely ignore this email.',
    ].join('\n');

    if (smtpHost && smtpUser && smtpPass) {
      const port = Number(process.env.SMTP_PORT || 587);
      const secure =
        String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
      const from = String(process.env.SMTP_FROM || smtpUser).trim();
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });
      await transporter.sendMail({
        from,
        to,
        subject,
        text: textBody,
      });
      return;
    }

    if (resendApiKey) {
      const from = String(
        process.env.EMAIL_FROM || 'Portfolio Control System <onboarding@resend.dev>'
      ).trim();
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject,
          text: textBody,
        }),
      });
      if (!resp.ok) {
        throw new Error(`Email service returned HTTP ${resp.status}`);
      }
      return;
    }

    throw Object.assign(
      new Error('Password reset email transport is not configured on the server.'),
      { status: 503 }
    );
  }

  function checkRateLimit(
    key: string,
    maxRequests: number,
    windowMs: number
  ): { allowed: boolean; retryAfterSec: number } {
    const now = nowFn();
    const cutoff = now - windowMs;
    const hits = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);
    if (hits.length >= maxRequests) {
      const oldest = hits[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      rateBuckets.set(key, hits);
      return { allowed: false, retryAfterSec };
    }
    hits.push(now);
    rateBuckets.set(key, hits);
    return { allowed: true, retryAfterSec: 0 };
  }

  function getFailureTracker(key: string): FailureTracker {
    const now = nowFn();
    const existing = loginFailureTrackers.get(key);
    if (!existing) {
      return { consecutiveFailures: 0, lockedUntil: 0, lastFailureAt: 0 };
    }
    if (existing.lockedUntil > 0 && existing.lockedUntil <= now) {
      const reset = { consecutiveFailures: 0, lockedUntil: 0, lastFailureAt: 0 };
      loginFailureTrackers.set(key, reset);
      return reset;
    }
    return existing;
  }

  async function recordLoginFailure(
    keys: string[]
  ): Promise<{ locked: boolean; retryAfterSec: number; failures: number }> {
    const now = nowFn();
    let maxFailures = 0;
    let locked = false;
    let maxRetryAfterSec = 0;

    for (const key of keys) {
      const current = getFailureTracker(key);
      const failures = current.consecutiveFailures + 1;
      const isLocked = failures >= MAX_FAILED_LOGIN_ATTEMPTS;
      const lockedUntil = isLocked ? now + LOGIN_LOCKOUT_MS : 0;
      loginFailureTrackers.set(key, {
        consecutiveFailures: failures,
        lockedUntil,
        lastFailureAt: now,
      });
      if (failures > maxFailures) maxFailures = failures;
      if (isLocked) {
        locked = true;
        maxRetryAfterSec = Math.ceil(LOGIN_LOCKOUT_MS / 1000);
      }
    }

    const delayMs = Math.min(4000, maxFailures * failureDelayBaseMs);
    await sleep(delayMs);

    return {
      locked,
      retryAfterSec: maxRetryAfterSec,
      failures: maxFailures,
    };
  }

  function clearLoginFailures(keys: string[]) {
    for (const key of keys) {
      loginFailureTrackers.delete(key);
    }
  }

  function signSessionToken(payload: object): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', sessionSigningKey).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function verifySignedSessionToken(token: string): Record<string, any> | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', sessionSigningKey)
      .update(body)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
  }

  function emitSessionCookie(req: Request, res: Response, token: string, maxAgeSec: number) {
    const https = isRequestHttps(req);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/api/admin',
      `Max-Age=${maxAgeSec}`,
      'HttpOnly',
    ];
    if (https) {
      parts.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      parts.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req: Request, res: Response) {
    emitSessionCookie(req, res, '', 0);
  }

  function getAllowedOriginsForRequest(req: Request): Set<string> {
    const allowed = new Set<string>();
    const host = req.get('x-forwarded-host') || req.get('host');
    const proto = isRequestHttps(req) ? 'https' : 'http';
    if (host) {
      allowed.add(`${proto}://${host}`);
      allowed.add(`https://${host}`);
      allowed.add(`http://${host}`);
    }
    if (process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')) {
      try {
        allowed.add(new URL(process.env.APP_URL).origin);
      } catch {}
    }
    for (const item of String(process.env.ALLOWED_ORIGIN || '').split(',')) {
      const trimmed = item.trim();
      if (trimmed) {
        try {
          allowed.add(new URL(trimmed).origin);
        } catch {}
      }
    }
    return allowed;
  }

  function resolveTrustedBaseUrl(req: Request): string {
    const allowed = getAllowedOriginsForRequest(req);
    const originHeader = req.get('origin');
    if (originHeader && allowed.has(originHeader)) {
      return originHeader;
    }
    if (process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')) {
      try {
        return new URL(process.env.APP_URL).origin;
      } catch {}
    }
    const host = req.get('x-forwarded-host') || req.get('host');
    const proto = isRequestHttps(req) ? 'https' : 'http';
    return host ? `${proto}://${host}` : 'http://localhost:3000';
  }

  function verifyMutationCsrf(
    req: Request,
    session?: SessionRecord
  ): { ok: boolean; reason?: string } {
    const xrw = String(req.headers['x-requested-with'] || '');
    if (xrw !== 'PortfolioAdmin') {
      return { ok: false, reason: 'Missing required CSRF request header.' };
    }

    const originHeader = req.get('origin');
    const refererHeader = req.get('referer');
    const allowedOrigins = getAllowedOriginsForRequest(req);

    if (originHeader) {
      if (!allowedOrigins.has(originHeader)) {
        return { ok: false, reason: 'Cross-origin mutation rejected.' };
      }
    } else if (refererHeader) {
      try {
        const refOrigin = new URL(refererHeader).origin;
        if (!allowedOrigins.has(refOrigin)) {
          return { ok: false, reason: 'Referer origin rejected.' };
        }
      } catch {
        return { ok: false, reason: 'Invalid referer header.' };
      }
    } else {
      return { ok: false, reason: 'Missing Origin header on state-changing request.' };
    }

    if (session) {
      const csrfHeader = String(req.headers['x-csrf-token'] || '');
      const a = Buffer.from(csrfHeader);
      const b = Buffer.from(session.csrfToken);
      if (a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'Invalid CSRF token.' };
      }
    }

    return { ok: true };
  }

  function purgeExpiredSessions() {
    const now = nowFn();
    for (const [jti, rec] of activeSessions.entries()) {
      if (rec.expiresAt <= now || revokedJtis.has(jti)) {
        activeSessions.delete(jti);
      }
    }
  }

  function extractVerifiedSession(req: Request): SessionRecord | null {
    purgeExpiredSessions();
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (!rawToken) return null;

    const decoded = verifySignedSessionToken(rawToken);
    if (!decoded || typeof decoded.jti !== 'string') return null;
    if (revokedJtis.has(decoded.jti)) return null;

    const record = activeSessions.get(decoded.jti);
    if (!record || record.expiresAt <= nowFn()) {
      activeSessions.delete(decoded.jti);
      return null;
    }

    // Re-verify session owner still matches configured administrator email
    const { email: configuredEmail } = getConfiguredAdminEmail();
    if (!configuredEmail || !constantTimeEmailMatch(record.email, configuredEmail)) {
      activeSessions.delete(decoded.jti);
      return null;
    }

    return record;
  }

  function issueSession(
    req: Request,
    res: Response,
    { email, name }: { email: string; name?: string }
  ): SessionRecord {
    const now = nowFn();
    const jti = crypto.randomUUID();
    const csrfToken = crypto.randomBytes(24).toString('base64url');

    const session: SessionRecord = {
      jti,
      email,
      name: name || 'Portfolio Admin',
      csrfToken,
      issuedAt: now,
      expiresAt: now + sessionTtlMs,
      uaSummary: String(req.get('user-agent') || 'Browser').slice(0, 120),
      ipHash: hashIp(getClientIp(req)),
    };

    activeSessions.set(jti, session);
    const signed = signSessionToken({ jti, exp: session.expiresAt });
    emitSessionCookie(req, res, signed, Math.max(1, Math.floor(sessionTtlMs / 1000)));
    return session;
  }

  function invalidateSession(jti: string) {
    revokedJtis.add(jti);
    activeSessions.delete(jti);
  }

  function revokeAllSessions(exceptJti?: string): number {
    let count = 0;
    for (const jti of Array.from(activeSessions.keys())) {
      if (jti !== exceptJti) {
        invalidateSession(jti);
        count += 1;
      }
    }
    return count;
  }

  function requireAdminSession(req: Request, res: Response, next: NextFunction) {
    const rl = checkRateLimit(`admin:${getClientIp(req)}`, 90, 60 * 1000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({ error: 'Too many administrative requests. Please slow down.' });
      return;
    }

    const session = extractVerifiedSession(req);
    if (!session) {
      res.status(401).json({ error: 'Administrator sign-in required.' });
      return;
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const csrf = verifyMutationCsrf(req, session);
      if (!csrf.ok) {
        recordSecurityEvent('csrf_block', 'blocked', csrf.reason || 'CSRF failure', req);
        res.status(403).json({ error: csrf.reason || 'CSRF validation failed.' });
        return;
      }
    }

    (req as any).adminSession = session;
    next();
  }

  function readPublicJsonFile(filename: string, fallback: any) {
    const dataDir = path.resolve(PROJECT_ROOT, 'data');
    const filePath = path.resolve(dataDir, filename);
    if (!filePath.startsWith(dataDir + path.sep) || !fs.existsSync(filePath)) {
      return fallback;
    }
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return fallback;
    }
  }

  function writePublicJsonFile(filename: string, payload: any) {
    const dataDir = path.resolve(PROJECT_ROOT, 'data');
    const targetPath = path.resolve(dataDir, filename);
    if (!targetPath.startsWith(dataDir + path.sep)) {
      throw new Error('Invalid destination path.');
    }
    fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }

  function readPrivateWorkspaceStore(): AdminWorkspaceStore {
    try {
      if (!fs.existsSync(workspaceFile)) return {};
      const parsed = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writePrivateWorkspaceStore(store: AdminWorkspaceStore) {
    ensureServerDataDir();
    fs.writeFileSync(
      workspaceFile,
      JSON.stringify({ ...store, updatedAt: new Date(nowFn()).toISOString() }, null, 2) + '\n',
      { encoding: 'utf8', mode: 0o600 }
    );
  }

  function serializeSession(session: SessionRecord) {
    return {
      jti: session.jti,
      email: session.email,
      name: session.name,
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
    };
  }

  app.use(express.json({ limit: MAX_JSON_BODY }));

  // Block any public HTTP access to server-private files or dotfiles
  app.use((req, res, next) => {
    const cleanPath = req.path.replace(/\/+/g, '/');
    if (cleanPath.startsWith('/server-data') || /\/\.[^/]/.test(cleanPath)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    next();
  });

  // Baseline security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isRequestHttps(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.path.startsWith('/data/') || req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  // Trailing slash normalization
  app.use((req, res, next) => {
    if (req.path === '/admin') {
      res.redirect(301, '/admin/');
      return;
    }
    if (req.path === '/memories') {
      res.redirect(301, '/memories/');
      return;
    }
    if (req.path === '/journal') {
      res.redirect(301, '/journal/');
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    const readiness = getBackendReadiness();
    res.json({
      ok: true,
      authMethod: 'email-password-bcrypt',
      backendReady: readiness.backendReady,
      adminEmailConfigured: readiness.adminEmailConfigured,
      setupRequired: readiness.setupRequired,
      passwordSource: readiness.passwordSource,
      passwordResetEmailConfigured: readiness.passwordResetEmailConfigured,
      missingConfig: readiness.missingConfig,
      invalidConfig: readiness.invalidConfig,
    });
  });

  // Auth status probe: never reveals admin email or password hashes to unauthenticated callers
  app.get('/api/admin/auth/status', (req, res) => {
    const readiness = getBackendReadiness();
    const session = readiness.backendReady ? extractVerifiedSession(req) : null;

    if (!session) {
      res.json({
        authenticated: false,
        backendReady: readiness.backendReady,
        adminEmailConfigured: readiness.adminEmailConfigured,
        setupRequired: readiness.setupRequired,
        passwordSource: readiness.passwordSource,
        passwordResetEmailConfigured: readiness.passwordResetEmailConfigured,
        missingConfig: readiness.missingConfig,
        invalidConfig: readiness.invalidConfig,
      });
      return;
    }

    res.json({
      authenticated: true,
      backendReady: readiness.backendReady,
      adminEmailConfigured: readiness.adminEmailConfigured,
      setupRequired: false,
      passwordSource: readiness.passwordSource,
      passwordResetEmailConfigured: readiness.passwordResetEmailConfigured,
      missingConfig: readiness.missingConfig,
      invalidConfig: readiness.invalidConfig,
      csrfToken: session.csrfToken,
      email: session.email,
      session: serializeSession(session),
    });
  });

  // Strict session probe (returns 401 unless authenticated)
  app.get('/api/admin/session', (req, res) => {
    const session = extractVerifiedSession(req);
    if (!session) {
      res.status(401).json({
        authenticated: false,
        error: 'Administrator sign-in required.',
      });
      return;
    }

    res.json({
      authenticated: true,
      csrfToken: session.csrfToken,
      session: serializeSession(session),
    });
  });

  // First-Run Password Setup (locked once claimed or whenever ADMIN_PASSWORD_HASH env is set)
  app.post('/api/admin/auth/setup', async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`setup:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({ error: 'Too many setup attempts. Please wait before retrying.' });
      return;
    }

    const csrf = verifyMutationCsrf(req);
    if (!csrf.ok) {
      recordSecurityEvent('csrf_blocked', 'blocked', csrf.reason || 'Setup CSRF rejected', req);
      res.status(403).json({ error: csrf.reason || 'Request origin rejected.' });
      return;
    }

    const readiness = getBackendReadiness();
    if (!readiness.backendReady) {
      res.status(503).json({
        error: `Admin setup disabled until backend configuration is complete: ${[...readiness.missingConfig, ...readiness.invalidConfig].join(', ')}`,
      });
      return;
    }

    const pwCfg = getActivePasswordConfig();
    if (!pwCfg.setupRequired) {
      res.status(409).json({ error: 'Administrator password has already been configured.' });
      return;
    }

    const { email: configuredEmail } = getConfiguredAdminEmail();
    const submittedEmail = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!constantTimeEmailMatch(submittedEmail, configuredEmail)) {
      recordSecurityEvent('setup_denied', 'blocked', 'Initial password setup attempted with non-matching email', req);
      res.status(403).json({ error: 'Email does not match the server-configured administrator email.' });
      return;
    }

    const strength = validatePasswordStrength(password);
    if (!strength.ok) {
      res.status(400).json({ error: strength.error });
      return;
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    const nowIso = new Date(nowFn()).toISOString();
    writeCredentialsStore({
      version: 1,
      adminEmail: configuredEmail,
      passwordHash,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const session = issueSession(req, res, { email: configuredEmail });
    recordSecurityEvent('admin_password_claimed', 'allowed', `Initial bcrypt password set for ${configuredEmail}`, req);

    res.json({
      authenticated: true,
      csrfToken: session.csrfToken,
      email: session.email,
      session: serializeSession(session),
    });
  });

  // Email + Password Sign In (bcrypt verification, rate limiting, progressive delay & temporary lockout)
  app.post('/api/admin/auth/login', async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`login_rl:${ip}`, 15, 5 * 60 * 1000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      recordSecurityEvent('rate_limit_blocked', 'blocked', 'Login rate limit exceeded', req);
      res.status(429).json({ error: 'Too many sign-in requests. Please wait a few minutes.' });
      return;
    }

    const csrf = verifyMutationCsrf(req);
    if (!csrf.ok) {
      recordSecurityEvent('csrf_blocked', 'blocked', csrf.reason || 'Login CSRF rejected', req);
      res.status(403).json({ error: csrf.reason || 'Request origin rejected.' });
      return;
    }

    const readiness = getBackendReadiness();
    if (!readiness.backendReady) {
      clearSessionCookie(req, res);
      res.status(503).json({
        error: `Admin login is disabled until backend configuration is set: ${[...readiness.missingConfig, ...readiness.invalidConfig].join(', ')}`,
        missingConfig: readiness.missingConfig,
        invalidConfig: readiness.invalidConfig,
      });
      return;
    }

    const pwCfg = getActivePasswordConfig();
    if (pwCfg.setupRequired || !pwCfg.configured) {
      res.status(409).json({
        error: 'Administrator password has not been set up yet. Complete first-time password setup first.',
        setupRequired: true,
      });
      return;
    }

    const trackerKeys = [`ip:${ip}`, 'account:admin'];
    for (const k of trackerKeys) {
      const tracker = getFailureTracker(k);
      if (tracker.lockedUntil > nowFn()) {
        const retryAfterSec = Math.max(1, Math.ceil((tracker.lockedUntil - nowFn()) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        recordSecurityEvent('login_lockout_blocked', 'blocked', 'Sign-in blocked during failure lockout', req);
        res.status(429).json({
          error: 'Too many failed login attempts. Sign-in is temporarily locked for 15 minutes.',
        });
        return;
      }
    }

    const submittedEmail = String(req.body?.email || '').trim().toLowerCase();
    const submittedPassword = typeof req.body?.password === 'string' ? req.body.password : '';
    const { email: configuredEmail } = getConfiguredAdminEmail();

    if (
      !submittedEmail ||
      submittedEmail.length > 254 ||
      !submittedPassword ||
      submittedPassword.length > MAX_PASSWORD_LENGTH
    ) {
      const failInfo = await recordLoginFailure(trackerKeys);
      recordSecurityEvent('login_failed', 'blocked', 'Malformed or empty login credentials rejected', req);
      if (failInfo.locked) {
        res.setHeader('Retry-After', String(failInfo.retryAfterSec));
        res.status(429).json({
          error: 'Too many failed login attempts. Sign-in is temporarily locked for 15 minutes.',
        });
        return;
      }
      res.status(401).json({ error: 'Invalid email address or password.' });
      return;
    }

    const emailMatches = constantTimeEmailMatch(submittedEmail, configuredEmail);
    const hashToCompare = emailMatches ? pwCfg.hash : DUMMY_BCRYPT_HASH;
    const passwordMatches = await bcrypt.compare(submittedPassword, hashToCompare);

    if (!emailMatches || !passwordMatches) {
      const failInfo = await recordLoginFailure(trackerKeys);
      recordSecurityEvent(
        'login_failed',
        'blocked',
        emailMatches
          ? `Incorrect password attempt for ${configuredEmail} (attempt ${failInfo.failures})`
          : `Unauthorized login attempt for unrecognized email (attempt ${failInfo.failures})`,
        req
      );
      if (failInfo.locked) {
        res.setHeader('Retry-After', String(failInfo.retryAfterSec));
        res.status(429).json({
          error: 'Too many failed login attempts. Sign-in is temporarily locked for 15 minutes.',
        });
        return;
      }
      res.status(401).json({ error: 'Invalid email address or password.' });
      return;
    }

    clearLoginFailures(trackerKeys);
    const existing = extractVerifiedSession(req);
    if (existing) {
      invalidateSession(existing.jti);
    }

    const session = issueSession(req, res, { email: configuredEmail });
    recordSecurityEvent('login_success', 'allowed', `Authenticated admin session granted for ${configuredEmail}`, req);

    res.json({
      authenticated: true,
      csrfToken: session.csrfToken,
      email: session.email,
      session: serializeSession(session),
    });
  });

  // Forgot Password: Request verified email ownership link (rate-limited, anti-enumeration)
  app.post('/api/admin/auth/forgot-password', async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`forgot_pw:${ip}`, 5, 15 * 60 * 1000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      recordSecurityEvent('rate_limit_blocked', 'blocked', 'Forgot-password rate limit exceeded', req);
      res.status(429).json({ error: 'Too many password reset requests. Please wait 15 minutes.' });
      return;
    }

    const csrf = verifyMutationCsrf(req);
    if (!csrf.ok) {
      recordSecurityEvent('csrf_blocked', 'blocked', csrf.reason || 'Forgot-password CSRF rejected', req);
      res.status(403).json({ error: csrf.reason || 'Request origin rejected.' });
      return;
    }

    const readiness = getBackendReadiness();
    if (!readiness.backendReady) {
      res.status(503).json({ error: 'Administrator email configuration is incomplete on the server.' });
      return;
    }

    if (!isResetEmailTransportConfigured()) {
      res.status(503).json({
        error:
          'Verified email password reset is unavailable until SMTP (SMTP_HOST, SMTP_USER, SMTP_PASS) or RESEND_API_KEY is configured in server Secrets.',
      });
      return;
    }

    const pwCfg = getActivePasswordConfig();
    if (pwCfg.source === 'env') {
      res.status(409).json({
        error:
          'Password is managed by the ADMIN_PASSWORD_HASH environment secret. Update or remove ADMIN_PASSWORD_HASH in your hosting Secrets to reset it.',
      });
      return;
    }

    const submittedEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!EMAIL_FORMAT_REGEX.test(submittedEmail) || submittedEmail.length > 254) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }

    const { email: configuredEmail } = getConfiguredAdminEmail();
    if (constantTimeEmailMatch(submittedEmail, configuredEmail)) {
      const rawToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const now = nowFn();
      writeResetTokenStore({
        version: 1,
        adminEmail: configuredEmail,
        tokenHash,
        createdAt: new Date(now).toISOString(),
        expiresAt: now + RESET_TOKEN_TTL_MS,
      });

      const baseUrl = resolveTrustedBaseUrl(req);
      const resetUrl = `${baseUrl}/admin/?resetToken=${encodeURIComponent(rawToken)}`;

      try {
        await dispatchPasswordResetEmail({
          to: configuredEmail,
          resetUrl,
          expiresMinutes: Math.round(RESET_TOKEN_TTL_MS / 60000),
        });
        recordSecurityEvent(
          'password_reset_requested',
          'allowed',
          `Verification link dispatched to configured admin email ${configuredEmail}`,
          req
        );
      } catch (err: any) {
        deleteResetTokenStore();
        recordSecurityEvent(
          'password_reset_email_failed',
          'blocked',
          'Failed to dispatch password reset email via configured transport',
          req
        );
        res.status(err?.status || 502).json({
          error: 'Could not send reset email. Check your server email transport settings.',
        });
        return;
      }
    } else {
      recordSecurityEvent(
        'password_reset_ignored',
        'blocked',
        'Password reset requested for non-admin email (ignored safely)',
        req
      );
    }

    res.json({
      ok: true,
      message:
        'If that email matches the configured administrator account, a single-use verification link has been sent.',
    });
  });

  // Reset Password: Verify single-use email token hash, update bcrypt hash, revoke all sessions
  app.post('/api/admin/auth/reset-password', async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`reset_pw:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({ error: 'Too many reset confirmation attempts. Please wait 15 minutes.' });
      return;
    }

    const csrf = verifyMutationCsrf(req);
    if (!csrf.ok) {
      recordSecurityEvent('csrf_blocked', 'blocked', csrf.reason || 'Reset-password CSRF rejected', req);
      res.status(403).json({ error: csrf.reason || 'Request origin rejected.' });
      return;
    }

    const readiness = getBackendReadiness();
    if (!readiness.backendReady) {
      res.status(503).json({ error: 'Server administrator configuration is incomplete.' });
      return;
    }

    const pwCfg = getActivePasswordConfig();
    if (pwCfg.source === 'env') {
      res.status(409).json({
        error:
          'Password is managed by the ADMIN_PASSWORD_HASH environment secret. Update or remove ADMIN_PASSWORD_HASH in your hosting Secrets.',
      });
      return;
    }

    const rawToken = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!rawToken || rawToken.length < 20 || rawToken.length > 256) {
      res.status(400).json({ error: 'Invalid or expired password reset link.' });
      return;
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.ok) {
      res.status(400).json({ error: strength.error });
      return;
    }

    const storedToken = readResetTokenStore();
    const { email: configuredEmail } = getConfiguredAdminEmail();
    if (
      !storedToken ||
      !storedToken.tokenHash ||
      storedToken.expiresAt <= nowFn() ||
      !constantTimeEmailMatch(storedToken.adminEmail || '', configuredEmail)
    ) {
      if (storedToken && storedToken.expiresAt <= nowFn()) {
        deleteResetTokenStore();
      }
      recordSecurityEvent('password_reset_failed', 'blocked', 'Missing or expired reset token rejected', req);
      res.status(401).json({ error: 'Invalid or expired password reset link. Request a new reset email.' });
      return;
    }

    const candidateHash = Buffer.from(crypto.createHash('sha256').update(rawToken).digest('hex'), 'utf8');
    const expectedHash = Buffer.from(storedToken.tokenHash, 'utf8');
    if (
      candidateHash.length !== expectedHash.length ||
      !crypto.timingSafeEqual(candidateHash, expectedHash)
    ) {
      recordSecurityEvent('password_reset_failed', 'blocked', 'Invalid reset token hash rejected', req);
      res.status(401).json({ error: 'Invalid or expired password reset link.' });
      return;
    }

    // Consume token immediately (single-use), update bcrypt hash, clear lockouts, revoke sessions
    deleteResetTokenStore();
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    const nowIso = new Date(nowFn()).toISOString();
    const existingCreds = readCredentialsStore();
    writeCredentialsStore({
      version: 1,
      adminEmail: configuredEmail,
      passwordHash,
      createdAt: existingCreds?.createdAt || nowIso,
      updatedAt: nowIso,
    });

    clearLoginFailures([`ip:${ip}`, 'account:admin']);
    revokeAllSessions();
    clearSessionCookie(req, res);

    recordSecurityEvent(
      'password_reset_completed',
      'allowed',
      `Password reset via verified email ownership for ${configuredEmail}`,
      req
    );

    res.json({
      ok: true,
      message: 'Password updated successfully. Sign in with your new password.',
    });
  });

  // Authenticated password change inside dashboard Section 11
  app.post('/api/admin/auth/change-password', requireAdminSession, async (req, res) => {
    const session = (req as any).adminSession as SessionRecord;
    const pwCfg = getActivePasswordConfig();
    if (pwCfg.source === 'env') {
      res.status(409).json({
        error:
          'Password is managed by the ADMIN_PASSWORD_HASH environment secret. Update or remove ADMIN_PASSWORD_HASH in your hosting Secrets.',
      });
      return;
    }
    if (!pwCfg.configured) {
      res.status(400).json({ error: 'No stored password credential found.' });
      return;
    }

    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (!currentPassword || !(await bcrypt.compare(currentPassword, pwCfg.hash))) {
      recordSecurityEvent('password_change_denied', 'blocked', 'Incorrect current password rejected', req);
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.ok) {
      res.status(400).json({ error: strength.error });
      return;
    }

    if (currentPassword === newPassword) {
      res.status(400).json({ error: 'New password must be different from your current password.' });
      return;
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    const nowIso = new Date(nowFn()).toISOString();
    const existingCreds = readCredentialsStore();
    writeCredentialsStore({
      version: 1,
      adminEmail: session.email,
      passwordHash,
      createdAt: existingCreds?.createdAt || nowIso,
      updatedAt: nowIso,
    });

    const revokedOthers = revokeAllSessions(session.jti);
    recordSecurityEvent(
      'password_changed',
      'allowed',
      `Administrator password rotated (${revokedOthers} other sessions revoked)`,
      req
    );

    res.json({
      ok: true,
      revokedOtherSessions: revokedOthers,
    });
  });

  // Logout & invalidate current session
  const handleLogoutRoute = (req: Request, res: Response) => {
    const session = extractVerifiedSession(req);
    const csrf = verifyMutationCsrf(req, session || undefined);
    if (!csrf.ok) {
      recordSecurityEvent('csrf_blocked', 'blocked', csrf.reason || 'Logout CSRF failure', req);
      res.status(403).json({ error: csrf.reason || 'CSRF validation failed.' });
      return;
    }
    if (session) {
      invalidateSession(session.jti);
      recordSecurityEvent(
        'admin_logout',
        'allowed',
        `Session ${session.jti.slice(0, 8)} invalidated (${session.email})`,
        req
      );
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  };
  app.post('/api/admin/auth/logout', handleLogoutRoute);
  app.post('/api/admin/logout', handleLogoutRoute);

  // Security & active sessions ledger (Section 11)
  app.get('/api/admin/security', requireAdminSession, (req, res) => {
    const current = (req as any).adminSession as SessionRecord;
    const readiness = getBackendReadiness();

    const sessions = Array.from(activeSessions.values()).map((s) => ({
      jti: s.jti,
      identity: s.email,
      issuedAt: s.issuedAt,
      expiresAt: s.expiresAt,
      uaSummary: s.uaSummary,
      ipHash: s.ipHash,
      current: s.jti === current.jti,
    }));

    res.json({
      authMethod: 'Email + Password (bcrypt)',
      adminAllowlistSource: readiness.adminAllowlistSource,
      passwordSource: readiness.passwordSource,
      passwordResetEmailConfigured: readiness.passwordResetEmailConfigured,
      sessionTtlMinutes: Math.round(sessionTtlMs / 60000),
      activeSessions: sessions,
      revokedCount: revokedJtis.size,
      events: securityEvents.slice(0, 30),
    });
  });

  app.post('/api/admin/sessions/revoke', requireAdminSession, (req, res) => {
    const current = (req as any).adminSession as SessionRecord;
    const targetJti = String(req.body?.jti || '').trim();
    const revokeOthers = Boolean(req.body?.revokeAllOthers);

    if (revokeOthers) {
      const count = revokeAllSessions(current.jti);
      recordSecurityEvent('sessions_revoked', 'allowed', `Revoked ${count} other active sessions`, req);
      res.json({ ok: true, revokedCount: count });
      return;
    }

    if (!targetJti || !activeSessions.has(targetJti)) {
      res.status(404).json({ error: 'Target session not found.' });
      return;
    }

    invalidateSession(targetJti);
    if (targetJti === current.jti) {
      clearSessionCookie(req, res);
    }
    recordSecurityEvent('session_revoked', 'allowed', `Revoked session ${targetJti.slice(0, 8)}`, req);
    res.json({ ok: true, selfRevoked: targetJti === current.jti });
  });

  // Load full workspace for verified admin (including private drafts stored outside /data/)
  app.get('/api/admin/workspace', requireAdminSession, (_req, res) => {
    const privateStore = readPrivateWorkspaceStore();
    const projectsPublic = readPublicJsonFile('projects.json', []);
    const memoriesPublic = readPublicJsonFile('memories.json', { categories: [], items: [] });
    const journalPublic = readPublicJsonFile('journal.json', { categories: [], items: [] });

    res.json({
      profile: readPublicJsonFile('profile.json', {}),
      projects: Array.isArray(privateStore.projects) ? privateStore.projects : projectsPublic,
      memories: privateStore.memories?.items ? privateStore.memories : memoriesPublic,
      journal: privateStore.journal?.items ? privateStore.journal : journalPublic,
      digitalPresence: readPublicJsonFile('digitalPresence.json', { categories: [], items: [] }),
      skills: readPublicJsonFile('skills.json', { categories: [], items: [] }),
      education: readPublicJsonFile('education.json', []),
      achievements: readPublicJsonFile('achievements.json', []),
      experience: readPublicJsonFile('experience.json', []),
      settings: readPublicJsonFile('settings.json', {}),
    });
  });

  // Persist section/collection cleanly: full drafts to private server store, published-only to /data/*.json
  app.post('/api/admin/local-sync', requireAdminSession, (req, res) => {
    const file = String(req.body?.file || '').trim();
    const allowedFiles = new Set([
      'profile.json',
      'projects.json',
      'memories.json',
      'journal.json',
      'digitalPresence.json',
      'skills.json',
      'education.json',
      'achievements.json',
      'experience.json',
      'settings.json',
    ]);
    if (!allowedFiles.has(file)) {
      res.status(400).json({ error: 'Invalid JSON file target.' });
      return;
    }

    const fullPayload = sanitizeJsonRecord(req.body?.data);
    let publicPayload = fullPayload;

    if (file === 'projects.json' && Array.isArray(fullPayload)) {
      const store = readPrivateWorkspaceStore();
      store.projects = fullPayload;
      writePrivateWorkspaceStore(store);
      publicPayload = fullPayload.filter((p: any) => p && p.published !== false);
    } else if (file === 'memories.json' && fullPayload && Array.isArray(fullPayload.items)) {
      const store = readPrivateWorkspaceStore();
      store.memories = fullPayload;
      writePrivateWorkspaceStore(store);
      publicPayload = {
        ...fullPayload,
        items: fullPayload.items.filter((m: any) => m && m.status === 'published'),
      };
    } else if (file === 'journal.json' && fullPayload && Array.isArray(fullPayload.items)) {
      const store = readPrivateWorkspaceStore();
      store.journal = fullPayload;
      writePrivateWorkspaceStore(store);
      publicPayload = {
        ...fullPayload,
        items: fullPayload.items.filter((j: any) => j && j.status === 'published'),
      };
    }

    try {
      writePublicJsonFile(file, publicPayload);
      recordSecurityEvent('content_save', 'allowed', `Saved ${file}`, req);
      res.json({ ok: true, file });
    } catch {
      res.status(400).json({ error: 'Invalid destination path.' });
    }
  });

  // Verified image upload (strict MIME + magic bytes + path confinement)
  app.post('/api/admin/upload', requireAdminSession, (req, res) => {
    const folder = String(req.body?.folder || '').trim();
    const filename = String(req.body?.filename || '').trim();
    const base64Data = String(req.body?.base64 || '').trim();

    const allowedFolders = new Set(['memories', 'platforms', 'journal', 'uploads']);
    if (!allowedFolders.has(folder)) {
      res.status(400).json({ error: 'Invalid upload directory.' });
      return;
    }
    if (!/^[a-zA-Z0-9_-]{3,80}\.(jpg|jpeg|png|webp)$/i.test(filename)) {
      res.status(400).json({ error: 'Invalid filename or extension.' });
      return;
    }

    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) {
      res.status(400).json({ error: 'Image size must be between 1 byte and 2.5 MB.' });
      return;
    }

    const detected = detectRasterMagicBytes(buf);
    if (!detected) {
      res.status(400).json({ error: 'File signature does not match JPEG, PNG, or WebP.' });
      return;
    }

    const baseDir = path.resolve(PROJECT_ROOT, 'assets', 'images', folder);
    fs.mkdirSync(baseDir, { recursive: true });
    const resolvedTarget = path.resolve(baseDir, filename);
    if (!resolvedTarget.startsWith(baseDir + path.sep)) {
      res.status(400).json({ error: 'Invalid target path.' });
      return;
    }

    fs.writeFileSync(resolvedTarget, buf);
    const relativePath = `./assets/images/${folder}/${filename}`;
    recordSecurityEvent('image_upload', 'allowed', `Uploaded ${relativePath}`, req);
    res.json({ ok: true, path: relativePath });
  });

  // Reject any unknown /api/* route with JSON 404 (never fall back to HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return app;
}
