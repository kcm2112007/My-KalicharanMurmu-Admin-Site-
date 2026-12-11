import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(process.cwd());
const RULES_TEXT = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const FIREBASE_CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'firebase-applet-config.json'), 'utf8')
);

const BASE_DOC_URL = `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/${FIREBASE_CONFIG.firestoreDatabaseId}/documents`;

test('Firestore rules enforce default-deny, UID registry lock, email verification, and no unrestricted test mode', () => {
  assert.match(RULES_TEXT, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.doesNotMatch(RULES_TEXT, /allow\s+read,\s*write\s*:\s*if\s+true/);
  assert.doesNotMatch(RULES_TEXT, /allow\s+write\s*:\s*if\s+true/);
  assert.match(RULES_TEXT, /request\.auth\.token\.firebase\.sign_in_provider == 'password'/);
  assert.match(RULES_TEXT, /request\.auth\.token\.email_verified == true/);
  assert.match(RULES_TEXT, /exists\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)/);
  assert.match(RULES_TEXT, /match \/admins\/\{uid\}\s*\{[\s\S]*?allow list, write: if false;/);
  assert.match(RULES_TEXT, /resource != null && resource\.data\.published == true/);
  assert.match(RULES_TEXT, /resource != null && resource\.data\.status == 'published'/);
});

test('Live Firestore rules allow public published reads only and reject unfiltered draft queries', async () => {
  const pubSite = await fetch(`${BASE_DOC_URL}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: { from: [{ collectionId: 'site_public' }], limit: 10 },
    }),
  });
  assert.equal(pubSite.status, 200, 'Public site_public query must be allowed');

  const pubProjects = await fetch(`${BASE_DOC_URL}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'projects' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'published' },
            op: 'EQUAL',
            value: { booleanValue: true },
          },
        },
        limit: 10,
      },
    }),
  });
  assert.equal(pubProjects.status, 200, 'Public published projects query must be allowed');

  // Unfiltered draft-exposing list queries MUST be rejected with 403 PERMISSION_DENIED
  for (const col of ['projects', 'memories', 'journal']) {
    const unfiltered = await fetch(`${BASE_DOC_URL}:runQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: { from: [{ collectionId: col }], limit: 10 },
      }),
    });
    assert.equal(
      unfiltered.status,
      403,
      `Unauthenticated unfiltered query on ${col} must return 403 PERMISSION_DENIED`
    );
  }
});

test('Live Firestore rules block unauthenticated access to private admin data and all direct writes', async () => {
  // Unauthenticated reads on private collections
  for (const docPath of ['admin_private/workspace', 'admin_audit/evt1', 'admins/fake-uid']) {
    const res = await fetch(`${BASE_DOC_URL}/${docPath}`);
    assert.equal(res.status, 403, `Unauthenticated GET ${docPath} must be rejected with 403`);
  }

  // Unauthenticated privilege escalation attempt (writing /admins/{uid})
  const escalateRes = await fetch(`${BASE_DOC_URL}/admins/attacker-uid`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { role: { stringValue: 'admin' } } }),
  });
  assert.equal(escalateRes.status, 403, 'Public self-elevation to /admins/{uid} must be rejected');

  // Unauthenticated writes to portfolio collections
  for (const target of ['site_public/profile', 'projects/p-hack', 'memories/m-hack', 'journal/j-hack']) {
    const writeRes = await fetch(`${BASE_DOC_URL}/${target}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { hacked: { booleanValue: true } } }),
    });
    assert.equal(writeRes.status, 403, `Unauthenticated write to ${target} must be rejected with 403`);
  }

  // Forged / invalid Bearer token cannot bypass authorization
  const forgedRes = await fetch(`${BASE_DOC_URL}/admin_private/workspace`, {
    headers: { Authorization: 'Bearer forged.invalid.token' },
  });
  assert.ok(
    forgedRes.status === 401 || forgedRes.status === 403,
    `Forged token must be rejected (got ${forgedRes.status})`
  );
});
