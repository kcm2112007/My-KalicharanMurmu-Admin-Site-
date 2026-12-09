const crypto = require('crypto');
const { onRequest } = require('firebase-functions/v2/https');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

if (!getApps().length) {
  initializeApp();
}

/**
 * Configure these via Firebase Functions environment variables / Secret Manager:
 * - ADMIN_EMAIL: Comma-separated allowlisted Google administrator email(s)
 * - ALLOWED_ORIGIN: Your GitHub Pages origin (e.g., https://USERNAME.github.io)
 * - ADMIN_SESSION_SECRET: 32+ byte random signing secret
 * - GITHUB_TOKEN (optional secret): Fine-grained token scoped strictly to Contents read/write on your portfolio repo
 * - GITHUB_REPO_OWNER / GITHUB_REPO_NAME / GITHUB_BRANCH
 */
function getAllowedAdmins() {
  return String(process.env.ADMIN_EMAIL || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function getAllowedAdminPhones() {
  const raw = String(process.env.ADMIN_PHONE || '+917001499325');
  return raw
    .split(',')
    .map((p) => p.trim().replace(/[\s()-]/g, ''))
    .filter(Boolean);
}

function getAllowedOrigins() {
  return String(process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

function setCors(req, res) {
  const origin = req.headers.origin;
  const allowed = getAllowedOrigins();
  if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-CSRF-Token');
}

async function verifyAdminRequest(req) {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ')) {
    throw Object.assign(new Error('Missing Firebase ID token.'), { status: 401 });
  }
  const idToken = authHeader.slice(7).trim();
  const decoded = await getAuth().verifyIdToken(idToken, true);
  const provider = decoded.firebase?.sign_in_provider;

  if (provider === 'google.com') {
    const admins = getAllowedAdmins();
    if (!decoded.email_verified || admins.length === 0 || !admins.includes(String(decoded.email || '').toLowerCase())) {
      throw Object.assign(new Error('This Google account is not authorized.'), { status: 403 });
    }
    return decoded;
  }

  if (provider === 'phone') {
    const phones = getAllowedAdminPhones();
    const cleanPhone = String(decoded.phone_number || '').trim().replace(/[\s()-]/g, '');
    if (!cleanPhone || !phones.includes(cleanPhone)) {
      throw Object.assign(new Error('This mobile number is not authorized.'), { status: 403 });
    }
    return decoded;
  }

  throw Object.assign(new Error('Verified Google account or authorized Mobile OTP required.'), { status: 403 });
}

exports.adminGateway = onRequest({ cors: false }, async (req, res) => {
  setCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    if (req.path === '/verify' && req.method === 'POST') {
      const decoded = await verifyAdminRequest(req);
      res.status(200).json({
        authenticated: true,
        admin: {
          uid: decoded.uid,
          email: decoded.email,
          name: decoded.name || '',
        },
      });
      return;
    }

    if (req.path === '/sync-github' && req.method === 'POST') {
      const decoded = await verifyAdminRequest(req);
      const token = process.env.GITHUB_TOKEN;
      const owner = process.env.GITHUB_REPO_OWNER;
      const repo = process.env.GITHUB_REPO_NAME;
      const branch = process.env.GITHUB_BRANCH || 'main';
      if (!token || !owner || !repo) {
        res.status(501).json({ error: 'GitHub sync secrets are not configured in Cloud Functions.' });
        return;
      }

      const filePath = String(req.body?.path || '');
      const allowedFiles = new Set([
        'data/profile.json',
        'data/projects.json',
        'data/memories.json',
        'data/journal.json',
        'data/digitalPresence.json',
        'data/skills.json',
        'data/education.json',
        'data/achievements.json',
        'data/experience.json',
        'data/settings.json',
      ]);
      if (!allowedFiles.has(filePath)) {
        res.status(400).json({ error: 'Unsupported repository file path.' });
        return;
      }

      const contentStr = JSON.stringify(req.body?.content ?? {}, null, 2) + '\n';
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath}`;

      const getResp = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Portfolio-Admin-CloudFunction',
        },
      });
      const existing = getResp.ok ? await getResp.json() : null;

      const putResp = await fetch(apiUrl, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'Portfolio-Admin-CloudFunction',
        },
        body: JSON.stringify({
          message: `Admin update: ${filePath} by ${decoded.email}`,
          content: Buffer.from(contentStr, 'utf8').toString('base64'),
          sha: existing?.sha || undefined,
          branch,
        }),
      });

      if (!putResp.ok) {
        res.status(502).json({ error: 'GitHub API update failed.' });
        return;
      }

      res.status(200).json({ ok: true, path: filePath, requestId: crypto.randomUUID() });
      return;
    }

    res.status(404).json({ error: 'Not found.' });
  } catch (err) {
    res.status(err.status || 401).json({ error: err.message || 'Unauthorized.' });
  }
});
