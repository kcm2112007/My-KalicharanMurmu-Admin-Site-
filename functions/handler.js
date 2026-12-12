import crypto from 'crypto';
import express from 'express';
import {
  isAllowedDataFilename,
  isAllowedRepoContentPath,
} from './githubClient.js';

const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;
const ALLOWED_UPLOAD_FOLDERS = new Set(['uploads', 'profile', 'memories', 'platforms', 'journal']);
const SAFE_UPLOAD_FILENAME_REGEX =
  /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}\.(jpg|jpeg|png|webp)$/i;
const ALLOWED_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function generateSafeUploadFilename(prefix, ext) {
  const safePrefix =
    String(prefix || 'img')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .replace(/^[^a-z0-9]+/, '')
      .slice(0, 24) || 'img';
  const rand = crypto.randomBytes(4).toString('hex');
  return `${safePrefix}-${Date.now()}-${rand}.${ext}`;
}

const WORKSPACE_FILE_KEY_MAP = {
  'profile.json': 'profile',
  'settings.json': 'settings',
  'skills.json': 'skills',
  'education.json': 'education',
  'achievements.json': 'achievements',
  'experience.json': 'experience',
  'digitalPresence.json': 'digitalPresence',
  'projects.json': 'projects',
  'memories.json': 'memories',
  'journal.json': 'journal',
};

function sanitizeJsonRecord(input) {
  if (Array.isArray(input)) {
    return input.map(sanitizeJsonRecord);
  }
  if (input && typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = sanitizeJsonRecord(v);
    }
    return out;
  }
  return input;
}

function detectRasterMagicBytes(buf) {
  if (!buf || buf.length < 12) return null;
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

function sanitizePublicSyncPayload(file, data) {
  if (file === 'projects.json') {
    const list = Array.isArray(data) ? data : [];
    return list.filter((item) => item && item.published !== false);
  }
  if (file === 'memories.json') {
    const items = Array.isArray(data?.items) ? data.items : [];
    return {
      categories: Array.isArray(data?.categories) ? data.categories : [],
      items: items.filter((item) => item && item.status === 'published'),
    };
  }
  if (file === 'journal.json') {
    const items = Array.isArray(data?.items) ? data.items : [];
    return {
      categories: Array.isArray(data?.categories) ? data.categories : [],
      items: items.filter((item) => item && item.status === 'published'),
    };
  }
  return data;
}

function parseAllowlistCsv(raw, { lowercase = false } = {}) {
  return String(raw || '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item && item !== '*' && !item.includes('YOUR_') && !item.includes('<'))
    .map((item) => (lowercase ? item.toLowerCase() : item));
}

function buildAllowedOriginSet(config, { allowLocalhost = false } = {}) {
  const allowed = new Set();
  for (const item of parseAllowlistCsv(config?.allowedOrigins)) {
    try {
      const parsed = new URL(item);
      const isLoopback =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]';
      if (parsed.protocol === 'https:' || (allowLocalhost && isLoopback)) {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore invalid origin entries safely
    }
  }

  const projectId = String(config?.projectId || '').trim();
  if (projectId && /^[a-z0-9-]+$/.test(projectId)) {
    allowed.add(`https://${projectId}.web.app`);
    allowed.add(`https://${projectId}.firebaseapp.com`);
  }

  if (allowLocalhost) {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
    allowed.add('http://localhost:5000');
    allowed.add('http://127.0.0.1:5000');
  }

  return allowed;
}

export function createAdminApiHandler({
  verifyIdToken,
  getConfig,
  githubClient,
  firestoreStore = null,
  nowFn = () => Date.now(),
  allowLocalhost = false,
}) {
  const app = express();
  app.disable('x-powered-by');

  const recentEvents = [];
  const rateBuckets = new Map();

  function checkRateLimit(key, maxRequests, windowMs) {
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

  async function recordAudit(type, outcome, detail, actorUid = '') {
    const entry = {
      id: crypto.randomUUID(),
      timestamp: new Date(nowFn()).toISOString(),
      type: String(type || 'event').slice(0, 80),
      outcome: outcome === 'allowed' ? 'allowed' : 'blocked',
      detail: String(detail || '').slice(0, 240),
      actorUid: String(actorUid || '').slice(0, 128),
    };
    recentEvents.unshift(entry);
    if (recentEvents.length > 50) recentEvents.length = 50;

    if (firestoreStore?.appendAuditEvent) {
      try {
        await firestoreStore.appendAuditEvent(entry);
      } catch {
        // Audit persistence fallback stays in memory if Firestore write is unavailable
      }
    }
  }

  // Firebase Cloud Functions v2 pre-parses JSON onto req.body before forwarding to Express;
  // skip express.json() if req.rawBody & req.body are already populated so the stream never hangs.
  const jsonParser = express.json({ limit: '5mb' });
  app.use((req, res, next) => {
    if (req.rawBody !== undefined && req.body !== undefined) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });

  // Security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Strict CORS origin validation (never wildcard on authenticated routes)
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (!origin) {
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    const cfg = getConfig();
    const allowedOrigins = buildAllowedOriginSet(cfg, {
      allowLocalhost: allowLocalhost || process.env.FUNCTIONS_EMULATOR === 'true',
    });

    if (!allowedOrigins.has(origin)) {
      res.status(403).json({
        error: 'Origin not allowed. Add your GitHub Pages origin to the server ALLOWED_ORIGINS secret.',
      });
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
    res.setHeader('Access-Control-Max-Age', '3600');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Normalize optional Cloud Function prefix (/adminApi/...) or direct (/...)
  function routePaths(...paths) {
    return paths;
  }

  function evaluateAdminAllowlist(decoded, cfg) {
    const adminUids = parseAllowlistCsv(cfg?.adminUid);
    const adminEmails = parseAllowlistCsv(cfg?.adminEmail, { lowercase: true });

    if (adminUids.length === 0 && adminEmails.length === 0) {
      return {
        configured: false,
        authorized: false,
        reason: 'Administrator allowlist (ADMIN_UID or ADMIN_EMAIL) is not configured on the backend.',
      };
    }

    const tokenUid = String(decoded?.uid || '').trim();
    const tokenEmail = String(decoded?.email || '').trim().toLowerCase();
    const emailVerified = Boolean(decoded?.email_verified);

    const uidMatch = adminUids.length > 0 && adminUids.includes(tokenUid);
    const emailMatch = adminEmails.length > 0 && Boolean(tokenEmail) && adminEmails.includes(tokenEmail);

    if (adminUids.length > 0 && adminEmails.length > 0) {
      if (uidMatch && emailMatch) {
        return { configured: true, authorized: true, allowlistMode: 'ADMIN_UID + ADMIN_EMAIL' };
      }
      return {
        configured: true,
        authorized: false,
        reason: 'This account does not match the authorized administrator UID and email.',
      };
    }

    if (adminUids.length > 0) {
      if (uidMatch) {
        return { configured: true, authorized: true, allowlistMode: 'ADMIN_UID' };
      }
      return {
        configured: true,
        authorized: false,
        reason: 'This account UID is not authorized for portfolio administration.',
      };
    }

    // ADMIN_EMAIL-only allowlist requires verified email ownership
    if (!emailMatch) {
      return {
        configured: true,
        authorized: false,
        reason: 'This email address is not authorized for portfolio administration.',
      };
    }
    if (!emailVerified) {
      return {
        configured: true,
        authorized: false,
        reason: 'Administrator email is not verified in Firebase Authentication. Verify your email or configure ADMIN_UID.',
      };
    }
    return { configured: true, authorized: true, allowlistMode: 'ADMIN_EMAIL (Verified)' };
  }

  async function requireVerifiedAdmin(req, res, next) {
    const clientIp =
      String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
      req.ip ||
      'unknown';
    const rl = checkRateLimit(`admin:${clientIp}`, 120, 60 * 1000);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please wait a moment and retry.' });
      return;
    }

    const cfg = getConfig();
    const adminUids = parseAllowlistCsv(cfg?.adminUid);
    const adminEmails = parseAllowlistCsv(cfg?.adminEmail, { lowercase: true });
    if (adminUids.length === 0 && adminEmails.length === 0) {
      res.status(503).json({
        error: 'Server administrator allowlist (ADMIN_UID or ADMIN_EMAIL) is not configured.',
      });
      return;
    }

    const authHeader = String(req.headers.authorization || '');
    const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader);
    if (!match) {
      await recordAudit('auth_missing_token', 'blocked', 'Request rejected without Bearer Firebase ID token');
      res.status(401).json({ error: 'Missing Firebase ID token. Please sign in.' });
      return;
    }

    let decoded;
    try {
      decoded = await verifyIdToken(match[1]);
    } catch {
      await recordAudit('auth_invalid_token', 'blocked', 'Invalid or expired Firebase ID token rejected');
      res.status(401).json({ error: 'Invalid or expired session token. Sign in again.' });
      return;
    }

    const decision = evaluateAdminAllowlist(decoded, cfg);
    if (!decision.authorized) {
      await recordAudit(
        'auth_unauthorized_account',
        'blocked',
        `Rejected non-admin account UID=${String(decoded?.uid || '').slice(0, 24)}`,
        decoded?.uid || ''
      );
      res.status(403).json({ error: decision.reason });
      return;
    }

    req.adminUser = {
      uid: String(decoded.uid),
      email: String(decoded.email || ''),
      emailVerified: Boolean(decoded.email_verified),
      allowlistMode: decision.allowlistMode,
    };
    next();
  }

  // Minimal public readiness ping (exposes zero secrets, emails, or UIDs)
  app.get(routePaths('/health', '/api/health'), (_req, res) => {
    const cfg = getConfig();
    const adminUids = parseAllowlistCsv(cfg?.adminUid);
    const adminEmails = parseAllowlistCsv(cfg?.adminEmail, { lowercase: true });
    const gh = githubClient.getTargetSummary();
    res.json({
      ok: true,
      authMethod: 'firebase-email-password',
      adminConfigured: adminUids.length > 0 || adminEmails.length > 0,
      githubConfigured: gh.configured,
    });
  });

  // Protected session verification endpoint
  app.get(routePaths('/session', '/api/admin/session'), requireVerifiedAdmin, async (req, res) => {
    const gh = githubClient.getTargetSummary();
    await recordAudit(
      'session_verified',
      'allowed',
      `Verified admin session via ${req.adminUser.allowlistMode}`,
      req.adminUser.uid
    );
    res.json({
      authenticated: true,
      admin: {
        uid: req.adminUser.uid,
        email: req.adminUser.email,
        emailVerified: req.adminUser.emailVerified,
        allowlistMode: req.adminUser.allowlistMode,
      },
      githubConfigured: gh.configured,
      githubRepo: gh.repoSlug,
      githubBranch: gh.branch,
    });
  });

  // Protected security & audit overview
  app.get(routePaths('/security', '/api/admin/security'), requireVerifiedAdmin, async (req, res) => {
    const gh = githubClient.getTargetSummary();
    let storedEvents = [];
    if (firestoreStore?.listAuditEvents) {
      try {
        storedEvents = await firestoreStore.listAuditEvents(25);
      } catch {
        storedEvents = [];
      }
    }
    const events = storedEvents.length > 0 ? storedEvents : recentEvents;

    res.json({
      authMethod: 'Firebase Authentication (Email + Password) & Cloud Functions Admin SDK',
      allowlistMode: req.adminUser.allowlistMode,
      adminEmail: req.adminUser.email,
      adminUid: req.adminUser.uid,
      githubConfigured: gh.configured,
      githubRepo: gh.repoSlug || 'Not configured',
      githubBranch: gh.branch,
      events: events.slice(0, 30),
    });
  });

  // Protected workspace loader (merges private Firestore drafts with public GitHub data/*.json)
  app.get(routePaths('/workspace', '/api/admin/workspace'), requireVerifiedAdmin, async (_req, res) => {
    let privateWorkspace = {};
    if (firestoreStore?.readWorkspace) {
      try {
        privateWorkspace = (await firestoreStore.readWorkspace()) || {};
      } catch {
        privateWorkspace = {};
      }
    }

    const gh = githubClient.getTargetSummary();
    const merged = { ...privateWorkspace };

    if (gh.configured) {
      const entries = Object.entries(WORKSPACE_FILE_KEY_MAP);
      const reads = await Promise.all(
        entries.map(async ([filename, key]) => {
          if (merged[key] !== undefined) return;
          try {
            const fileObj = await githubClient.getFile(`data/${filename}`);
            if (fileObj.exists && fileObj.contentText) {
              merged[key] = JSON.parse(fileObj.contentText);
            }
          } catch {
            // Fall back gracefully to static /data/*.json if a file is absent or malformed
          }
        })
      );
      void reads;
    }

    res.json({
      workspace: Object.keys(merged).length > 0 ? merged : null,
      source: Object.keys(privateWorkspace).length > 0 ? 'firestore+github' : 'github',
    });
  });

  // Protected content sync endpoint: isolates drafts in Firestore and commits sanitized public JSON to GitHub
  app.post(routePaths('/local-sync', '/sync', '/api/admin/local-sync'), requireVerifiedAdmin, async (req, res) => {
    const file = String(req.body?.file || '').trim();
    const rawData = req.body?.data;

    if (!isAllowedDataFilename(file)) {
      res.status(400).json({ error: 'Disallowed target filename.' });
      return;
    }
    if (rawData === undefined || rawData === null || typeof rawData !== 'object') {
      res.status(400).json({ error: 'Invalid JSON payload.' });
      return;
    }

    const safeData = sanitizeJsonRecord(rawData);
    const workspaceKey = WORKSPACE_FILE_KEY_MAP[file];

    if (firestoreStore?.saveWorkspaceSection && workspaceKey) {
      try {
        await firestoreStore.saveWorkspaceSection(workspaceKey, safeData, req.adminUser.uid);
      } catch {
        // Proceed with GitHub public sync cleanly if Firestore private workspace is unavailable
      }
    }

    const publicPayload = sanitizePublicSyncPayload(file, safeData);
    const base64Json = Buffer.from(JSON.stringify(publicPayload, null, 2) + '\n', 'utf8').toString('base64');

    const commitRes = await githubClient.putFileBase64(
      `data/${file}`,
      base64Json,
      `chore(content): update data/${file} via admin console`
    );

    await recordAudit('content_sync', 'allowed', `Synced data/${file} to GitHub`, req.adminUser.uid);

    res.json({
      ok: true,
      file: `data/${file}`,
      commitSha: commitRes.commitSha,
      draftsIsolated: file === 'projects.json' || file === 'memories.json' || file === 'journal.json',
    });
  });

  // Protected image upload endpoint: validates MIME + magic bytes, prevents accidental overwrites, commits to GitHub
  app.post(routePaths('/upload', '/api/admin/upload'), requireVerifiedAdmin, async (req, res, next) => {
    try {
      const folder = String(req.body?.folder || 'uploads').trim();
      const requestedFilename = String(req.body?.filename || '').trim();
      const prefix = String(req.body?.prefix || 'img').trim();
      const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
      const allowOverwrite = req.body?.overwrite === true;
      const rawBase64 = String(req.body?.base64 || '');

      if (!ALLOWED_UPLOAD_FOLDERS.has(folder)) {
        res.status(400).json({ error: 'Invalid upload directory. Only approved image folders are allowed.' });
        return;
      }

      if (mimeType && !ALLOWED_MIME_TO_EXT[mimeType]) {
        res.status(400).json({ error: 'Unsupported image MIME type. Use JPG, PNG, or WebP.' });
        return;
      }

      if (requestedFilename && !SAFE_UPLOAD_FILENAME_REGEX.test(requestedFilename)) {
        res.status(400).json({
          error: 'Invalid image filename. Use alphanumeric characters with .jpg, .png, or .webp.',
        });
        return;
      }

      const cleanBase64 = rawBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '').replace(/\s+/g, '');
      if (!cleanBase64) {
        res.status(400).json({ error: 'Missing image payload.' });
        return;
      }

      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0) {
        res.status(400).json({ error: 'Image file is empty.' });
        return;
      }
      if (buffer.length > MAX_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Image exceeds the 2.5 MB maximum upload size limit.' });
        return;
      }

      const detected = detectRasterMagicBytes(buffer);
      if (!detected) {
        res.status(400).json({ error: 'File contents do not match a valid JPG, PNG, or WebP image signature.' });
        return;
      }

      if (mimeType && ALLOWED_MIME_TO_EXT[mimeType] !== detected) {
        res.status(400).json({ error: 'Declared image MIME type does not match actual file signature.' });
        return;
      }

      let finalFilename = requestedFilename;
      if (finalFilename) {
        const ext = finalFilename.split('.').pop()?.toLowerCase();
        const extNormalized = ext === 'jpeg' ? 'jpg' : ext;
        if (detected !== extNormalized) {
          res.status(400).json({ error: 'File extension does not match actual JPG, PNG, or WebP file signature.' });
          return;
        }
      } else {
        finalFilename = generateSafeUploadFilename(prefix, detected);
      }

      const repoPath = `assets/images/${folder}/${finalFilename}`;
      if (!isAllowedRepoContentPath(repoPath)) {
        res.status(400).json({ error: 'Disallowed image upload path.' });
        return;
      }

      const commitRes = await githubClient.putFileBase64(
        repoPath,
        buffer.toString('base64'),
        `chore(media): upload ${repoPath} via admin console`,
        { allowOverwrite }
      );

      await recordAudit('media_upload', 'allowed', `Uploaded ${repoPath} to GitHub`, req.adminUser.uid);

      res.json({
        ok: true,
        path: `./${repoPath}`,
        rawUrl: commitRes.rawUrl || '',
        filename: finalFilename,
        bytes: buffer.length,
        sha: commitRes.sha || null,
        commitSha: commitRes.commitSha || null,
      });
    } catch (err) {
      next(err);
    }
  });

  // Protected safe asset deletion endpoint
  app.delete(routePaths('/asset', '/api/admin/asset'), requireVerifiedAdmin, async (req, res, next) => {
    try {
      const rawPath = String(req.body?.path || req.query?.path || '').trim().replace(/^\.\//, '');
      if (!isAllowedRepoContentPath(rawPath) || rawPath.startsWith('data/')) {
        res.status(400).json({ error: 'Disallowed asset deletion path.' });
        return;
      }

      const commitRes = await githubClient.deleteFile(
        rawPath,
        `chore(media): remove ${rawPath} via admin console`
      );

      await recordAudit('media_delete', 'allowed', `Deleted ${rawPath} from GitHub`, req.adminUser.uid);

      res.json({
        ok: true,
        path: rawPath,
        commitSha: commitRes.commitSha,
      });
    } catch (err) {
      next(err);
    }
  });

  // Consistent JSON error handler
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({ error: 'Image upload payload exceeds the maximum allowed size (2.5 MB).' });
      return;
    }
    const status = Number(err?.status) >= 400 && Number(err?.status) < 600 ? Number(err.status) : 500;
    const message = status >= 500 && !err?.status ? 'Internal backend error.' : err?.message || 'Request failed.';
    res.status(status).json({ error: message });
  });

  return app;
}
