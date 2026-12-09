import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const SESSION_COOKIE_NAME = 'portfolio_admin_session';
const SESSION_TTL_MS = 60 * 60 * 1000; // 60 minutes
const MAX_JSON_BODY = '2mb';
const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;
const DEFAULT_BOOTSTRAP_ADMINS = [
  'mmanager268@gmail.com',
  'kalicharanmurmu23199@gmail.com',
];
const DEFAULT_BOOTSTRAP_PHONES = ['+917001499325'];

const SESSION_SIGNING_KEY =
  process.env.ADMIN_SESSION_SECRET ||
  process.env.SESSION_SECRET ||
  crypto.randomBytes(32).toString('hex');

interface FirebaseConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseConfig {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error('firebase-applet-config.json is missing.');
  }
  const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  if (!parsed?.projectId || String(parsed.projectId).includes('remixed-project-id')) {
    throw new Error('firebase-applet-config.json contains invalid or placeholder projectId.');
  }
  return parsed;
}

const firebaseConfig = loadFirebaseConfig();
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

interface SessionRecord {
  jti: string;
  uid: string;
  provider: 'google.com' | 'phone';
  identity: string;
  email: string;
  phoneNumber: string;
  name: string;
  picture: string;
  csrfToken: string;
  issuedAt: number;
  expiresAt: number;
  uaSummary: string;
  ipHash: string;
}

interface SecurityEvent {
  id: string;
  timestamp: string;
  type: string;
  outcome: 'allowed' | 'blocked';
  detail: string;
  ipHash: string;
}

const activeSessions = new Map<string, SessionRecord>();
const revokedJtis = new Set<string>();
const securityEvents: SecurityEvent[] = [];
const rateBuckets = new Map<string, number[]>();
const failedAuthBuckets = new Map<string, number[]>();

function getClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || req.socket.remoteAddress || 'unknown';
}

function hashIp(ip: string): string {
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 12);
}

function recordSecurityEvent(type: string, outcome: 'allowed' | 'blocked', detail: string, req: Request) {
  securityEvents.unshift({
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    type,
    outcome,
    detail: detail.slice(0, 240),
    ipHash: hashIp(getClientIp(req)),
  });
  if (securityEvents.length > 60) {
    securityEvents.length = 60;
  }
}

function getAllowedAdminEmails(): { emails: string[]; source: 'env' | 'runtime-default' } {
  const raw = String(process.env.ADMIN_EMAIL || '').trim();
  if (raw) {
    return {
      emails: raw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
      source: 'env',
    };
  }
  return {
    emails: DEFAULT_BOOTSTRAP_ADMINS.map((e) => e.toLowerCase()),
    source: 'runtime-default',
  };
}

function getAllowedAdminPhones(): { phones: string[]; source: 'env' | 'runtime-default' } {
  const raw = String(process.env.ADMIN_PHONE || '').trim();
  if (raw) {
    return {
      phones: raw
        .split(',')
        .map((p) => p.trim().replace(/[\s()-]/g, ''))
        .filter(Boolean),
      source: 'env',
    };
  }
  return {
    phones: [...DEFAULT_BOOTSTRAP_PHONES],
    source: 'runtime-default',
  };
}

function isAllowedAdminEmail(email: string | undefined): boolean {
  if (!email) return false;
  const { emails } = getAllowedAdminEmails();
  return emails.includes(email.trim().toLowerCase());
}

function isAllowedAdminPhone(phone: string | undefined): boolean {
  if (!phone) return false;
  const clean = phone.trim().replace(/[\s()-]/g, '');
  const { phones } = getAllowedAdminPhones();
  return phones.includes(clean);
}

function verifyDecodedAdminIdentity(decoded: any): {
  ok: boolean;
  reason?: string;
  provider?: 'google.com' | 'phone';
  identity?: string;
  email?: string;
  phoneNumber?: string;
} {
  const provider = decoded?.firebase?.sign_in_provider;
  if (provider === 'google.com') {
    const email = String(decoded.email || '').trim().toLowerCase();
    if (!decoded.email_verified) {
      return { ok: false, reason: 'Verified Google account sign-in is required.' };
    }
    if (!isAllowedAdminEmail(email)) {
      return { ok: false, reason: 'Access denied. This Google account is not authorized as administrator.' };
    }
    return { ok: true, provider: 'google.com', identity: email, email, phoneNumber: '' };
  }

  if (provider === 'phone') {
    const phoneNumber = String(decoded.phone_number || '').trim().replace(/[\s()-]/g, '');
    if (!phoneNumber) {
      return { ok: false, reason: 'Verified mobile phone OTP is required.' };
    }
    if (!isAllowedAdminPhone(phoneNumber)) {
      return { ok: false, reason: 'Access denied. This mobile number is not authorized as administrator.' };
    }
    return { ok: true, provider: 'phone', identity: phoneNumber, email: '', phoneNumber };
  }

  return { ok: false, reason: 'Verified Google account or authorized Mobile OTP sign-in is required.' };
}

function checkRateLimit(bucketMap: Map<string, number[]>, key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const hits = (bucketMap.get(key) || []).filter((ts) => ts > cutoff);
  if (hits.length >= maxRequests) {
    const oldest = hits[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    bucketMap.set(key, hits);
    return { allowed: false, retryAfterSec };
  }
  hits.push(now);
  bucketMap.set(key, hits);
  return { allowed: true, retryAfterSec: 0 };
}

function signToken(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySignedToken(token: string): Record<string, any> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(body).digest('base64url');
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

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      result[k] = decodeURIComponent(v);
    }
  }
  return result;
}

function isRequestHttps(req: Request): boolean {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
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

function verifyMutationCsrf(req: Request, session?: SessionRecord): { ok: boolean; reason?: string } {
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
  const now = Date.now();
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
  const decoded = verifySignedToken(rawToken);
  if (!decoded || typeof decoded.jti !== 'string') return null;
  if (revokedJtis.has(decoded.jti)) return null;
  const record = activeSessions.get(decoded.jti);
  if (!record || record.expiresAt <= Date.now()) {
    activeSessions.delete(decoded.jti);
    return null;
  }
  const stillAllowed =
    record.provider === 'phone'
      ? isAllowedAdminPhone(record.phoneNumber)
      : isAllowedAdminEmail(record.email);
  if (!stillAllowed) {
    revokedJtis.add(record.jti);
    activeSessions.delete(record.jti);
    return null;
  }
  return record;
}

function requireAdminSession(req: Request, res: Response, next: NextFunction) {
  const rl = checkRateLimit(rateBuckets, `admin:${getClientIp(req)}`, 80, 60 * 1000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    res.status(429).json({ error: 'Too many administrative requests. Please slow down.' });
    return;
  }

  const session = extractVerifiedSession(req);
  if (!session) {
    res.status(401).json({ error: 'Administrator session required.' });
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

function toFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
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

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(express.json({ limit: MAX_JSON_BODY }));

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

  // Health Check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      firebaseConfigured: true,
      projectId: firebaseConfig.projectId,
    });
  });

  // Exchange verified Firebase Google Sign-In ID token for HttpOnly session cookie
  app.post('/api/admin/session', async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit(rateBuckets, `login:${ip}`, 15, 5 * 60 * 1000);
    const failRl = checkRateLimit(failedAuthBuckets, `login_fail_check:${ip}`, 30, 15 * 60 * 1000);
    if (!rl.allowed || !failRl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec || failRl.retryAfterSec || 60));
      recordSecurityEvent('rate_limit', 'blocked', 'Login rate limit exceeded', req);
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
      return;
    }

    const csrf = verifyMutationCsrf(req);
    if (!csrf.ok) {
      recordSecurityEvent('csrf_block', 'blocked', csrf.reason || 'Login CSRF rejected', req);
      res.status(403).json({ error: csrf.reason || 'Request origin rejected.' });
      return;
    }

    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : String(req.body?.idToken || '').trim();

    if (!idToken || idToken.length > 8192) {
      recordSecurityEvent('login_attempt', 'blocked', 'Missing or malformed ID token', req);
      res.status(401).json({ error: 'Valid Google sign-in token is required.' });
      return;
    }

    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      const check = verifyDecodedAdminIdentity(decoded);
      if (!check.ok || !check.provider || !check.identity) {
        checkRateLimit(failedAuthBuckets, `login_fail:${ip}`, 5, 15 * 60 * 1000);
        recordSecurityEvent(
          'unauthorized_account',
          'blocked',
          check.reason || `Rejected non-allowlisted account (${decoded.uid})`,
          req
        );
        res.status(403).json({ error: check.reason || 'Access denied.' });
        return;
      }

      const now = Date.now();
      const jti = crypto.randomUUID();
      const csrfToken = crypto.randomBytes(24).toString('base64url');
      const session: SessionRecord = {
        jti,
        uid: decoded.uid,
        provider: check.provider,
        identity: check.identity,
        email: check.email || '',
        phoneNumber: check.phoneNumber || '',
        name: String(decoded.name || check.identity),
        picture: String(decoded.picture || ''),
        csrfToken,
        issuedAt: now,
        expiresAt: now + SESSION_TTL_MS,
        uaSummary: String(req.get('user-agent') || 'Browser').slice(0, 120),
        ipHash: hashIp(ip),
      };

      activeSessions.set(jti, session);
      const signed = signToken({ jti, uid: decoded.uid, exp: session.expiresAt });
      emitSessionCookie(req, res, signed, Math.floor(SESSION_TTL_MS / 1000));
      recordSecurityEvent(
        'admin_login',
        'allowed',
        `Authenticated ${check.provider} admin (${decoded.uid})`,
        req
      );

      const { source } = getAllowedAdminEmails();
      res.json({
        authenticated: true,
        csrfToken,
        allowlistSource: source,
        session: {
          jti: session.jti,
          uid: session.uid,
          provider: session.provider,
          identity: session.identity,
          email: session.email,
          phoneNumber: session.phoneNumber,
          name: session.name,
          picture: session.picture,
          issuedAt: session.issuedAt,
          expiresAt: session.expiresAt,
        },
      });
    } catch (err) {
      recordSecurityEvent('token_rejected', 'blocked', 'Invalid, expired, or forged Firebase ID token', req);
      res.status(401).json({ error: 'Authentication token is invalid or expired.' });
    }
  });

  // Check active session
  app.get('/api/admin/session', (req, res) => {
    const session = extractVerifiedSession(req);
    if (!session) {
      res.status(401).json({ authenticated: false, error: 'No active administrator session.' });
      return;
    }
    const { source } = getAllowedAdminEmails();
    res.json({
      authenticated: true,
      csrfToken: session.csrfToken,
      allowlistSource: source,
      session: {
        jti: session.jti,
        uid: session.uid,
        provider: session.provider,
        identity: session.identity,
        email: session.email,
        phoneNumber: session.phoneNumber,
        name: session.name,
        picture: session.picture,
        issuedAt: session.issuedAt,
        expiresAt: session.expiresAt,
      },
    });
  });

  // Logout & invalidate current session
  app.post('/api/admin/logout', (req, res) => {
    const session = extractVerifiedSession(req);
    const csrf = verifyMutationCsrf(req, session || undefined);
    if (!csrf.ok) {
      res.status(403).json({ error: csrf.reason || 'CSRF validation failed.' });
      return;
    }
    if (session) {
      revokedJtis.add(session.jti);
      activeSessions.delete(session.jti);
      recordSecurityEvent('admin_logout', 'allowed', `Session ${session.jti.slice(0, 8)} invalidated`, req);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Security & active sessions telemetry (Section 11)
  app.get('/api/admin/security', requireAdminSession, (req, res) => {
    const current = (req as any).adminSession as SessionRecord;
    const { source, emails } = getAllowedAdminEmails();
    const { phones } = getAllowedAdminPhones();
    const sessions = Array.from(activeSessions.values()).map((s) => ({
      jti: s.jti,
      email: s.identity || s.email || s.phoneNumber,
      provider: s.provider,
      issuedAt: s.issuedAt,
      expiresAt: s.expiresAt,
      uaSummary: s.uaSummary,
      ipHash: s.ipHash,
      current: s.jti === current.jti,
    }));

    res.json({
      allowlistSource: source,
      configuredAdminCount: emails.length + phones.length,
      sessionTtlMinutes: Math.round(SESSION_TTL_MS / 60000),
      activeSessions: sessions,
      revokedCount: revokedJtis.size,
      events: securityEvents.slice(0, 25),
    });
  });

  // Revoke another or target session
  app.post('/api/admin/sessions/revoke', requireAdminSession, (req, res) => {
    const current = (req as any).adminSession as SessionRecord;
    const targetJti = String(req.body?.jti || '').trim();
    const revokeOthers = Boolean(req.body?.revokeAllOthers);

    if (revokeOthers) {
      let count = 0;
      for (const jti of Array.from(activeSessions.keys())) {
        if (jti !== current.jti) {
          revokedJtis.add(jti);
          activeSessions.delete(jti);
          count += 1;
        }
      }
      recordSecurityEvent('sessions_revoked', 'allowed', `Revoked ${count} other active sessions`, req);
      res.json({ ok: true, revokedCount: count });
      return;
    }

    if (!targetJti || !activeSessions.has(targetJti)) {
      res.status(404).json({ error: 'Target session not found.' });
      return;
    }

    revokedJtis.add(targetJti);
    activeSessions.delete(targetJti);
    if (targetJti === current.jti) {
      clearSessionCookie(req, res);
    }
    recordSecurityEvent('session_revoked', 'allowed', `Revoked session ${targetJti.slice(0, 8)}`, req);
    res.json({ ok: true, selfRevoked: targetJti === current.jti });
  });

  // Server-authorized Firestore REST commit proxy (validates session + fresh Firebase ID token)
  app.post('/api/admin/firestore/write', requireAdminSession, async (req, res) => {
    const session = (req as any).adminSession as SessionRecord;
    const idToken = String(req.headers['x-firebase-token'] || '').trim();
    if (!idToken) {
      res.status(401).json({ error: 'Fresh Firebase ID token header is required.' });
      return;
    }

    let decoded;
    try {
      decoded = await adminAuth.verifyIdToken(idToken);
      const check = verifyDecodedAdminIdentity(decoded);
      if (!check.ok || decoded.uid !== session.uid) {
        res.status(403).json({ error: 'Token identity mismatch or unauthorized account.' });
        return;
      }
    } catch {
      res.status(401).json({ error: 'Firebase ID token expired or invalid.' });
      return;
    }

    const collection = String(req.body?.collection || '').trim();
    const docId = String(req.body?.docId || '').trim();
    const data = sanitizeJsonRecord(req.body?.data);
    const isCreate = Boolean(req.body?.isCreate);

    const allowedCollections = new Set([
      'site_public',
      'projects',
      'memories',
      'journal',
      'admin_audit',
      'admin_private',
    ]);
    if (!allowedCollections.has(collection) || !/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) {
      res.status(400).json({ error: 'Invalid target collection or document ID.' });
      return;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      res.status(400).json({ error: 'Document payload must be an object.' });
      return;
    }

    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const docPath = `projects/${firebaseConfig.projectId}/databases/${encodeURIComponent(dbId)}/documents/${collection}/${docId}`;
    const commitUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${encodeURIComponent(dbId)}/documents:commit`;

    // Bind ownership/actor UID from the cryptographically verified Firebase ID token
    if (collection === 'site_public' || collection === 'admin_private') {
      data.docKey = docId;
      data.updatedBy = decoded.uid;
    } else if (collection === 'admin_audit') {
      data.id = docId;
      data.actorUid = decoded.uid;
    } else {
      data.id = docId;
      data.authorId = decoded.uid;
    }

    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === 'createdAt' || k === 'updatedAt') continue;
      fields[k] = toFirestoreValue(v);
    }

    const fieldTransforms: Array<{ fieldPath: string; setToServerValue: string }> = [
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
    ];
    if (isCreate) {
      fieldTransforms.push({ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' });
    }

    const writeOp: any = {
      update: {
        name: docPath,
        fields,
      },
      updateTransforms: fieldTransforms,
    };
    if (!isCreate && collection !== 'admin_audit') {
      writeOp.updateMask = {
        fieldPaths: Object.keys(fields),
      };
    }

    const writes: any[] = [writeOp];

    try {
      const resp = await fetch(commitUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ writes }),
      });

      const body = await resp.json();
      if (!resp.ok) {
        res.status(resp.status).json({ error: body?.error?.message || 'Firestore write rejected.' });
        return;
      }
      recordSecurityEvent('content_write', 'allowed', `${collection}/${docId} committed`, req);
      res.json({ ok: true, collection, docId });
    } catch {
      res.status(502).json({ error: 'Failed to reach Firestore API.' });
    }
  });

  // Server-authorized Firestore REST delete
  app.post('/api/admin/firestore/delete', requireAdminSession, async (req, res) => {
    const session = (req as any).adminSession as SessionRecord;
    const idToken = String(req.headers['x-firebase-token'] || '').trim();
    if (!idToken) {
      res.status(401).json({ error: 'Fresh Firebase ID token header is required.' });
      return;
    }

    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      const check = verifyDecodedAdminIdentity(decoded);
      if (!check.ok || decoded.uid !== session.uid) {
        res.status(403).json({ error: 'Unauthorized delete attempt.' });
        return;
      }
    } catch {
      res.status(401).json({ error: 'Firebase ID token expired or invalid.' });
      return;
    }

    const collection = String(req.body?.collection || '').trim();
    const docId = String(req.body?.docId || '').trim();
    const allowedCollections = new Set(['projects', 'memories', 'journal', 'admin_private']);
    if (!allowedCollections.has(collection) || !/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) {
      res.status(400).json({ error: 'Invalid collection or document ID.' });
      return;
    }

    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const deleteUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${encodeURIComponent(dbId)}/documents/${collection}/${docId}`;
    try {
      const resp = await fetch(deleteUrl, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!resp.ok) {
        res.status(resp.status).json({ error: 'Firestore delete rejected.' });
        return;
      }
      recordSecurityEvent('content_delete', 'allowed', `Deleted ${collection}/${docId}`, req);
      res.json({ ok: true });
    } catch {
      res.status(502).json({ error: 'Failed to reach Firestore API.' });
    }
  });

  // Verified local image upload for preview/assets (strict MIME + magic bytes + path confinement)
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

    const baseDir = path.resolve(__dirname, 'assets', 'images', folder);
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

  // Sync sanitized public JSON snapshots locally (strictly public/published content only)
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

    let payload = sanitizeJsonRecord(req.body?.data);
    // Enforce public draft isolation even in synced static JSON files
    if (file === 'projects.json' && Array.isArray(payload)) {
      payload = payload.filter((p: any) => p && p.published !== false);
    } else if (file === 'memories.json' && payload && Array.isArray(payload.items)) {
      payload = { ...payload, items: payload.items.filter((m: any) => m && m.status === 'published') };
    } else if (file === 'journal.json' && payload && Array.isArray(payload.items)) {
      payload = { ...payload, items: payload.items.filter((j: any) => j && j.status === 'published') };
    }

    const dataDir = path.resolve(__dirname, 'data');
    const targetPath = path.resolve(dataDir, file);
    if (!targetPath.startsWith(dataDir + path.sep)) {
      res.status(400).json({ error: 'Invalid destination path.' });
      return;
    }

    fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    recordSecurityEvent('local_sync', 'allowed', `Synced public ${file}`, req);
    res.json({ ok: true, file });
  });

  // Reject any unknown /api/* route with JSON 404 (never fall back to HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
  } else {
    app.use('/data', express.static(path.resolve(__dirname, 'data')));
    app.use('/assets', express.static(path.resolve(__dirname, 'assets')));
    app.get('/firebase-applet-config.json', (_req, res) =>
      res.sendFile(path.resolve(__dirname, 'firebase-applet-config.json'))
    );
    app.get('/favicon.svg', (_req, res) => res.sendFile(path.resolve(__dirname, 'favicon.svg')));
    app.get('/robots.txt', (_req, res) => res.sendFile(path.resolve(__dirname, 'robots.txt')));
    app.get('/sitemap.xml', (_req, res) => res.sendFile(path.resolve(__dirname, 'sitemap.xml')));

    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Portfolio server running at http://localhost:${PORT}`);
  });
}

startServer();
