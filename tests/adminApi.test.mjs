import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { isValidAdminApiUrl, resolveAdminApiUrl } from '../assets/js/config.js';
import { createGitHubContentClient } from '../functions/githubClient.js';
import { createAdminApiHandler } from '../functions/handler.js';

function createTestServer({
  adminUid = 'uid-admin-1',
  adminEmail = 'admin@example.com',
  allowedOrigins = 'https://owner.github.io',
  githubToken = 'ghp_test_secret_token_never_exposed',
  githubOwner = 'owner',
  githubRepo = 'portfolio',
  githubBranch = 'main',
} = {}) {
  const githubFiles = new Map([
    [
      'data/profile.json',
      {
        sha: 'sha-profile-1',
        content: JSON.stringify({ name: 'Portfolio Owner' }),
      },
    ],
    [
      'data/memories.json',
      {
        sha: 'sha-memories-1',
        content: JSON.stringify({ categories: ['Campus'], items: [] }),
      },
    ],
  ]);

  const githubCalls = [];

  const mockFetch = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    githubCalls.push({ method, url, body: options.body ? JSON.parse(options.body) : null });

    const marker = '/contents/';
    const idx = url.indexOf(marker);
    assert.ok(idx !== -1, `Unexpected URL: ${url}`);
    const pathAndQuery = url.slice(idx + marker.length);
    const repoPath = decodeURIComponent(pathAndQuery.split('?')[0]);

    if (method === 'GET') {
      const existing = githubFiles.get(repoPath);
      if (!existing) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          sha: existing.sha,
          content: Buffer.from(existing.content, 'utf8').toString('base64'),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (method === 'PUT') {
      const parsed = JSON.parse(options.body);
      const existing = githubFiles.get(repoPath);
      if (existing) {
        assert.equal(parsed.sha, existing.sha, 'PUT must include existing file SHA');
      }
      const nextSha = `sha-next-${githubCalls.length}`;
      githubFiles.set(repoPath, {
        sha: nextSha,
        content: Buffer.from(parsed.content, 'base64').toString('utf8'),
      });
      return new Response(
        JSON.stringify({
          content: { sha: nextSha },
          commit: { sha: `commit-${githubCalls.length}` },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (method === 'DELETE') {
      const parsed = JSON.parse(options.body);
      const existing = githubFiles.get(repoPath);
      assert.ok(existing, 'DELETE target must exist');
      assert.equal(parsed.sha, existing.sha, 'DELETE must send current SHA');
      githubFiles.delete(repoPath);
      return new Response(JSON.stringify({ commit: { sha: `del-${githubCalls.length}` } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`Unsupported mock method ${method}`);
  };

  const firestoreState = { workspace: {}, audit: [] };
  const firestoreStore = {
    async readWorkspace() {
      return { ...firestoreState.workspace };
    },
    async saveWorkspaceSection(sectionKey, value) {
      firestoreState.workspace[sectionKey] = value;
    },
    async appendAuditEvent(entry) {
      firestoreState.audit.push(entry);
    },
    async listAuditEvents(n = 25) {
      return firestoreState.audit.slice(-n).reverse();
    },
  };

  const getConfig = () => ({
    projectId: 'gen-lang-client-0115010363',
    adminUid,
    adminEmail,
    allowedOrigins,
    githubToken,
    githubOwner,
    githubRepo,
    githubBranch,
  });

  const githubClient = createGitHubContentClient(
    () => ({
      token: githubToken,
      owner: githubOwner,
      repo: githubRepo,
      branch: githubBranch,
    }),
    mockFetch
  );

  const verifyIdToken = async (token) => {
    if (token === 'valid-admin-token') {
      return { uid: 'uid-admin-1', email: 'admin@example.com', email_verified: true };
    }
    if (token === 'valid-unverified-admin-email') {
      return { uid: 'uid-other-9', email: 'admin@example.com', email_verified: false };
    }
    if (token === 'valid-non-admin-token') {
      return { uid: 'uid-intruder-2', email: 'intruder@example.com', email_verified: true };
    }
    throw new Error('Token expired or invalid');
  };

  const app = createAdminApiHandler({
    verifyIdToken,
    getConfig,
    githubClient,
    firestoreStore,
  });

  return { app, githubFiles, githubCalls, firestoreState };
}

async function withHttpServer(app, fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('Cloud Functions backend: strict CORS allowlisting and wildcard rejection', async () => {
  const { app } = createTestServer({ allowedOrigins: '*, https://owner.github.io' });
  await withHttpServer(app, async (baseUrl) => {
    const allowedPreflight = await fetch(`${baseUrl}/session`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://owner.github.io' },
    });
    assert.equal(allowedPreflight.status, 204);
    assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'https://owner.github.io');

    const blockedOrigin = await fetch(`${baseUrl}/session`, {
      method: 'GET',
      headers: {
        Origin: 'https://evil-attacker.example',
        Authorization: 'Bearer valid-admin-token',
      },
    });
    assert.equal(blockedOrigin.status, 403);
    assert.equal(blockedOrigin.headers.get('access-control-allow-origin'), null);
  });
});

test('Cloud Functions backend: fail-closed when server allowlist is unconfigured', async () => {
  const { app } = createTestServer({ adminUid: '', adminEmail: '' });
  await withHttpServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/session`, {
      headers: { Authorization: 'Bearer valid-admin-token' },
    });
    assert.equal(res.status, 503);
  });
});

test('Cloud Functions backend: rejects missing, expired/invalid, and unauthorized accounts', async () => {
  const { app } = createTestServer();
  await withHttpServer(app, async (baseUrl) => {
    const noToken = await fetch(`${baseUrl}/session`);
    assert.equal(noToken.status, 401);

    const badToken = await fetch(`${baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer expired-garbage-token' },
    });
    assert.equal(badToken.status, 401);

    const nonAdmin = await fetch(`${baseUrl}/session`, {
      headers: { Authorization: 'Bearer valid-non-admin-token' },
    });
    assert.equal(nonAdmin.status, 403);

    const directWriteBlocked = await fetch(`${baseUrl}/local-sync`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-non-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: 'profile.json', data: { name: 'Hacked' } }),
    });
    assert.equal(directWriteBlocked.status, 403);
  });
});

test('Cloud Functions backend: email-only allowlist requires verified email', async () => {
  const { app } = createTestServer({ adminUid: '', adminEmail: 'admin@example.com' });
  await withHttpServer(app, async (baseUrl) => {
    const unverified = await fetch(`${baseUrl}/session`, {
      headers: { Authorization: 'Bearer valid-unverified-admin-email' },
    });
    assert.equal(unverified.status, 403);

    const verified = await fetch(`${baseUrl}/session`, {
      headers: { Authorization: 'Bearer valid-admin-token' },
    });
    assert.equal(verified.status, 200);
  });
});

test('Cloud Functions backend: authorized admin sync isolates drafts, validates SHA & paths, and never leaks secrets', async () => {
  const { app, githubFiles, githubCalls, firestoreState } = createTestServer();
  await withHttpServer(app, async (baseUrl) => {
    const sessionRes = await fetch(`${baseUrl}/session`, {
      headers: { Authorization: 'Bearer valid-admin-token' },
    });
    assert.equal(sessionRes.status, 200);
    const sessionJson = await sessionRes.json();
    assert.equal(sessionJson.authenticated, true);
    assert.equal(sessionJson.admin.uid, 'uid-admin-1');

    // Security endpoint must never expose GITHUB_TOKEN
    const secRes = await fetch(`${baseUrl}/security`, {
      headers: { Authorization: 'Bearer valid-admin-token' },
    });
    assert.equal(secRes.status, 200);
    const secText = await secRes.text();
    assert.equal(secText.includes('ghp_test_secret_token_never_exposed'), false);

    // Sync memories with 1 draft + 1 published
    const syncRes = await fetch(`${baseUrl}/local-sync`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        file: 'memories.json',
        data: {
          categories: ['Campus'],
          items: [
            { id: 'm1', caption: 'Public photo', status: 'published' },
            { id: 'm2', caption: 'Secret draft', status: 'draft' },
          ],
        },
      }),
    });
    assert.equal(syncRes.status, 200);

    // Draft is preserved privately in Firestore workspace
    assert.equal(firestoreState.workspace.memories.items.length, 2);
    // GitHub public data/memories.json MUST strictly strip drafts and fetch SHA before PUT
    const committedMemories = JSON.parse(githubFiles.get('data/memories.json').content);
    assert.equal(committedMemories.items.length, 1);
    assert.equal(committedMemories.items[0].id, 'm1');
    assert.equal(githubCalls[0].method, 'GET');
    assert.equal(githubCalls[1].method, 'PUT');
    assert.equal(githubCalls[1].body.sha, 'sha-memories-1');

    // Path traversal or arbitrary file overwrite must fail with 400
    const badPath = await fetch(`${baseUrl}/local-sync`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: '../.github/workflows/deploy.yml', data: {} }),
    });
    assert.equal(badPath.status, 400);

    // Valid PNG upload succeeds; spoofed HTML-as-PNG fails
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const uploadOk = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'memories',
        filename: 'test-photo-1.png',
        base64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(uploadOk.status, 200);
    const uploadJson = await uploadOk.json();
    assert.equal(uploadJson.path, './assets/images/memories/test-photo-1.png');

    const uploadSpoof = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'memories',
        filename: 'evil.png',
        base64: Buffer.from('<html><script>alert(1)</script></html>').toString('base64'),
      }),
    });
    assert.equal(uploadSpoof.status, 400);

    // Asset deletion: allowed image succeeds with SHA, protected data JSON fails
    const delProtected = await fetch(`${baseUrl}/asset`, {
      method: 'DELETE',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: 'data/profile.json' }),
    });
    assert.equal(delProtected.status, 400);

    const delImage = await fetch(`${baseUrl}/asset`, {
      method: 'DELETE',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: './assets/images/memories/test-photo-1.png' }),
    });
    assert.equal(delImage.status, 200);
    assert.equal(githubFiles.has('assets/images/memories/test-photo-1.png'), false);

    // Audit records never include Bearer tokens or secrets
    const auditSerialized = JSON.stringify(firestoreState.audit);
    assert.equal(auditSerialized.includes('valid-admin-token'), false);
    assert.equal(auditSerialized.includes('ghp_test_secret_token_never_exposed'), false);
  });
});

test('Frontend config rejects localhost URLs in production and placeholders', () => {
  assert.equal(isValidAdminApiUrl(''), false);
  assert.equal(isValidAdminApiUrl('http://localhost:5001/proj/us-central1/adminApi'), false);
  assert.equal(isValidAdminApiUrl('https://us-central1-YOUR_PROJECT_ID.cloudfunctions.net/adminApi'), false);
  assert.equal(isValidAdminApiUrl('http://insecure.example.com/adminApi'), false);
  assert.equal(
    isValidAdminApiUrl('https://us-central1-gen-lang-client-0115010363.cloudfunctions.net/adminApi/'),
    true
  );
  assert.equal(resolveAdminApiUrl({ adminApiUrl: 'https://adminapi-abc123-uc.a.run.app/' }), 'https://adminapi-abc123-uc.a.run.app');
});

test('Image upload: server generates safe filenames, prevents accidental overwrites, and fetches SHA on explicit update', async () => {
  const { app, githubFiles } = createTestServer();
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  await withHttpServer(app, async (baseUrl) => {
    // 1. Valid profile image upload with server-generated safe filename
    const uploadRes = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'profile',
        prefix: '../../avatar!@#',
        mimeType: 'image/jpeg',
        base64: jpegBytes.toString('base64'),
      }),
    });
    assert.equal(uploadRes.status, 200);
    const body = await uploadRes.json();
    assert.match(body.path, /^\.\/assets\/images\/profile\/avatar-\d+-[a-f0-9]{8}\.jpg$/);
    assert.match(body.rawUrl, /^https:\/\/raw\.githubusercontent\.com\/owner\/portfolio\/main\/assets\/images\/profile\/avatar-/);
    assert.ok(body.commitSha);

    // 2. Uploading an existing filename with overwrite=false MUST fail with 409 (prevents accidental overwrite)
    const firstFixed = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'profile',
        filename: 'portrait-main.png',
        mimeType: 'image/png',
        base64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(firstFixed.status, 200);

    const accidentalOverwrite = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'profile',
        filename: 'portrait-main.png',
        mimeType: 'image/png',
        base64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(accidentalOverwrite.status, 409);

    // 3. Explicit overwrite=true retrieves existing SHA and succeeds
    const explicitUpdate = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'profile',
        filename: 'portrait-main.png',
        mimeType: 'image/png',
        overwrite: true,
        base64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(explicitUpdate.status, 200);
    assert.equal(githubFiles.has('assets/images/profile/portrait-main.png'), true);
  });
});

test('Image upload: rejects unsupported files, MIME spoofing, path traversal, oversized payloads, and unauthorized callers', async () => {
  const { app } = createTestServer();
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const oversizedBytes = Buffer.concat([jpegBytes, Buffer.alloc(2.6 * 1024 * 1024, 0x41)]);

  await withHttpServer(app, async (baseUrl) => {
    // Unauthorized: no token -> 401
    const noAuth = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: 'profile', mimeType: 'image/jpeg', base64: jpegBytes.toString('base64') }),
    });
    assert.equal(noAuth.status, 401);

    // Unauthorized: non-admin UID -> 403
    const nonAdmin = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-non-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: 'profile', mimeType: 'image/jpeg', base64: jpegBytes.toString('base64') }),
    });
    assert.equal(nonAdmin.status, 403);

    // Unsupported MIME type (SVG/script) -> 400
    const badMime = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: 'profile',
        mimeType: 'image/svg+xml',
        base64: Buffer.from('<svg onload=alert(1)></svg>').toString('base64'),
      }),
    });
    assert.equal(badMime.status, 400);

    // MIME vs actual signature mismatch (JPEG bytes claiming image/png) -> 400
    const mimeMismatch = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: 'profile',
        mimeType: 'image/png',
        base64: jpegBytes.toString('base64'),
      }),
    });
    assert.equal(mimeMismatch.status, 400);

    // Path traversal directory & filename -> 400
    const badFolder = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: '../.github/workflows',
        mimeType: 'image/jpeg',
        base64: jpegBytes.toString('base64'),
      }),
    });
    assert.equal(badFolder.status, 400);

    const badFilename = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: 'profile',
        filename: '../../index.html',
        mimeType: 'image/jpeg',
        base64: jpegBytes.toString('base64'),
      }),
    });
    assert.equal(badFilename.status, 400);

    // Oversized image (> 2.5 MB) -> 413
    const tooLarge = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: 'profile',
        mimeType: 'image/jpeg',
        base64: oversizedBytes.toString('base64'),
      }),
    });
    assert.equal(tooLarge.status, 413);
  });
});

test('Image upload: handles GitHub API failure safely without leaking secrets and allows clean retry', async () => {
  let attempt = 0;
  const flakyFetch = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    if (method === 'GET') {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }
    attempt += 1;
    if (attempt === 1) {
      return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 403 });
    }
    return new Response(
      JSON.stringify({
        content: { sha: 'sha-retry-ok' },
        commit: { sha: 'commit-retry-ok' },
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const githubClient = createGitHubContentClient(
    () => ({
      token: 'ghp_super_secret_token_must_never_leak',
      owner: 'owner',
      repo: 'portfolio',
      branch: 'main',
    }),
    flakyFetch
  );

  const app = createAdminApiHandler({
    verifyIdToken: async () => ({ uid: 'uid-admin-1', email: 'admin@example.com', email_verified: true }),
    getConfig: () => ({
      projectId: 'gen-lang-client-0115010363',
      adminUid: 'uid-admin-1',
      allowedOrigins: 'https://owner.github.io',
    }),
    githubClient,
  });

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  await withHttpServer(app, async (baseUrl) => {
    const failedRes = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: 'profile',
        prefix: 'avatar',
        mimeType: 'image/png',
        base64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(failedRes.status, 502);
    const failedText = await failedRes.text();
    assert.equal(failedText.includes('ghp_super_secret_token_must_never_leak'), false);

    // Retry succeeds cleanly
    const retryRes = await fetch(`${baseUrl}/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: 'profile',
        prefix: 'avatar',
        mimeType: 'image/png',
        base64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(retryRes.status, 200);
    const retryJson = await retryRes.json();
    assert.equal(retryJson.commitSha, 'commit-retry-ok');
  });
});
