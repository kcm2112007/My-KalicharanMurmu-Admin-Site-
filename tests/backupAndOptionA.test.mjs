import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  BACKUP_FORMAT_VERSION,
  BACKUP_SCHEMA_VERSION,
  buildPublicBackupZipBytes,
  buildValidatedPublicBackup,
} from '../admin/backupExportService.js';
import { validateImageReference } from '../admin/imageReferenceHelper.js';

function createSampleWorkspace() {
  return {
    profile: {
      name: 'Arjun Roy',
      title: 'Civil Engineering Student',
      location: 'West Bengal, India',
      headline: 'Engineering & Systems',
      shortIntro: 'Short bio',
      bio: 'Detailed biography text',
      interests: ['CAD', 'Web Systems'],
      email: 'public@example.com',
      photo: './assets/images/cyber-portrait.jpg',
      socialLinks: [{ id: 's1', label: 'LinkedIn', url: 'https://linkedin.com/in/example' }],
      // Private metadata that MUST be stripped:
      updatedBy: 'secret-admin-uid-123',
      updatedAt: '2026-12-11T10:00:00.000Z',
      authorId: 'secret-admin-uid-123',
    },
    projects: [
      {
        id: 'proj-pub-1',
        name: 'Structural Beam Calculator',
        description: 'Published engineering project',
        technologies: ['JavaScript'],
        status: 'Completed',
        image: './assets/images/cyber-project.jpg',
        featured: true,
        published: true,
        order: 1,
        authorId: 'secret-admin-uid-123',
      },
      {
        id: 'proj-draft-1',
        name: 'Unpublished Secret Project',
        description: 'Must never leak into public backup',
        published: false,
        order: 2,
      },
    ],
    skills: {
      categories: ['Engineering'],
      items: [{ id: 'sk-1', name: 'AutoCAD', category: 'Engineering', proficiency: 85, order: 1 }],
    },
    education: [{ id: 'edu-1', institution: 'Polytechnic', qualification: 'Diploma', order: 1 }],
    achievements: [{ id: 'ach-1', title: 'Honors', issuer: 'Institute', date: '2025' }],
    experience: [{ id: 'exp-1', position: 'Intern', organization: 'Studio', startDate: '2025' }],
    memories: {
      categories: ['Campus'],
      items: [
        {
          id: 'mem-pub-1',
          title: 'Survey Lab',
          caption: 'Published memory caption',
          images: [{ url: './assets/images/memories/lab.jpg', alt: 'Survey lab' }],
          coverImage: './assets/images/memories/lab.jpg',
          status: 'published',
          order: 1,
          updatedBy: 'secret-admin-uid-123',
        },
        {
          id: 'mem-draft-1',
          title: 'Private Draft Memory',
          caption: 'Never export this draft',
          images: [{ url: './assets/images/memories/draft.jpg', alt: 'Draft' }],
          status: 'draft',
          order: 2,
        },
      ],
    },
    journal: {
      categories: ['Notes'],
      items: [
        {
          id: 'j-pub-1',
          title: 'Published Engineering Note',
          slug: 'published-engineering-note',
          content: 'Full article body',
          status: 'published',
          order: 1,
          authorId: 'secret-admin-uid-123',
        },
        {
          id: 'j-draft-1',
          title: 'Private Draft Note',
          slug: 'private-draft-note',
          content: 'Draft secret text',
          status: 'draft',
          order: 2,
        },
      ],
    },
    digitalPresence: {
      categories: ['My Websites'],
      items: [
        {
          id: 'dp-pub-1',
          platformName: 'Portfolio',
          displayTitle: 'Main Site',
          url: 'https://example.com',
          visible: true,
          order: 1,
        },
        {
          id: 'dp-hidden-1',
          platformName: 'Hidden Tool',
          displayTitle: 'Internal Dashboard',
          url: 'https://internal.example.com',
          visible: false,
          order: 2,
        },
      ],
    },
    settings: {
      siteTitle: 'Arjun Roy Portfolio',
      seoDescription: 'Engineering & web portfolio',
      defaultTheme: 'dark',
      favicon: './favicon.svg',
      footerText: 'Built with precision',
      sectionVisibility: { about: true, projects: true, memories: true },
      contact: {
        enabled: true,
        formspreeEndpoint: 'https://formspree.io/f/mvkodere',
        successMessage: 'Sent!',
        errorMessage: 'Failed!',
      },
      // Should be stripped:
      adminUid: 'secret-admin-uid-123',
      passwordHash: 'should-never-exist',
    },
    // Private collections injected accidentally must never appear in output
    admins: [{ uid: 'secret-admin-uid-123', role: 'admin' }],
    admin_private: [{ secret: 'super-secret' }],
    admin_audit: [{ type: 'login', uid: 'secret-admin-uid-123' }],
  };
}

test('Backup export validates, excludes drafts/hidden items, strips private fields, and generates valid ZIP', () => {
  const workspace = createSampleWorkspace();
  const result = buildValidatedPublicBackup(workspace, {
    loadedCollections: { site_public: true, projects: true, memories: true, journal: true },
    exportedAt: '2026-12-11T15:00:00.000Z',
  });

  assert.equal(result.valid, true, `Expected valid backup, got errors: ${result.errors.join('; ')}`);
  assert.equal(result.errors.length, 0);
  assert.equal(result.manifest.schemaVersion, BACKUP_SCHEMA_VERSION);
  assert.equal(result.manifest.backupFormatVersion, BACKUP_FORMAT_VERSION);
  assert.equal(result.manifest.publishedContentStatus, 'published-only');

  // Verify draft/hidden exclusion counts
  assert.equal(result.summary.excludedDrafts.projects, 1);
  assert.equal(result.summary.excludedDrafts.memories, 1);
  assert.equal(result.summary.excludedDrafts.journal, 1);
  assert.equal(result.summary.excludedDrafts.digitalPresenceHidden, 1);
  assert.equal(result.summary.excludedDraftsTotal, 4);

  // Verify zero leakage of drafts, private keys, or UIDs in any exported file
  for (const file of result.files) {
    assert.doesNotMatch(file.jsonText, /Unpublished Secret Project/);
    assert.doesNotMatch(file.jsonText, /Private Draft Memory/);
    assert.doesNotMatch(file.jsonText, /Private Draft Note/);
    assert.doesNotMatch(file.jsonText, /Internal Dashboard/);
    assert.doesNotMatch(file.jsonText, /secret-admin-uid-123/);
    assert.doesNotMatch(file.jsonText, /passwordHash/);
    assert.doesNotMatch(file.jsonText, /admin_private/);
    assert.doesNotMatch(file.jsonText, /admin_audit/);
    assert.doesNotThrow(() => JSON.parse(file.jsonText));
  }

  // Verify ZIP binary builds and extracts cleanly via Python standard zipfile (CRC-32 & structure check)
  const zipBytes = buildPublicBackupZipBytes(result);
  assert.ok(zipBytes instanceof Uint8Array && zipBytes.length > 500);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'portfolio-backup-test-'));
  const zipPath = path.join(tmpDir, 'backup.zip');
  fs.writeFileSync(zipPath, zipBytes);

  try {
    const pyOut = execFileSync(
      'python3',
      [
        '-c',
        `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    assert bad is None, f"Corrupt entry in ZIP: {bad}"
    names = sorted(zf.namelist())
    manifest = json.loads(zf.read('backup-manifest.json').decode('utf-8'))
    projects = json.loads(zf.read('data/projects.json').decode('utf-8'))
    print(json.dumps({"names": names, "manifest": manifest, "projectIds": [p["id"] for p in projects]}))
        `,
        zipPath,
      ],
      { encoding: 'utf-8' }
    );

    const parsed = JSON.parse(pyOut);
    assert.ok(parsed.names.includes('backup-manifest.json'));
    assert.ok(parsed.names.includes('README-BACKUP.txt'));
    assert.ok(parsed.names.includes('data/profile.json'));
    assert.ok(parsed.names.includes('data/projects.json'));
    assert.ok(parsed.names.includes('data/memories.json'));
    assert.ok(parsed.names.includes('data/journal.json'));
    assert.ok(parsed.names.includes('data/digitalPresence.json'));
    assert.ok(parsed.names.includes('data/settings.json'));
    assert.deepEqual(parsed.projectIds, ['proj-pub-1']);
    assert.equal(parsed.manifest.publishedContentStatus, 'published-only');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Backup export blocks incomplete Firestore loads and secret tokens', () => {
  const workspace = createSampleWorkspace();

  const incomplete = buildValidatedPublicBackup(workspace, {
    loadedCollections: { site_public: true, projects: false, memories: true, journal: true },
  });
  assert.equal(incomplete.valid, false);
  assert.ok(incomplete.errors.some((e) => e.includes('projects')));
  assert.throws(() => buildPublicBackupZipBytes(incomplete));

  const tainted = createSampleWorkspace();
  tainted.profile.bio = 'Oops leaked token ghp_1234567890abcdefghij';
  const secretBlocked = buildValidatedPublicBackup(tainted, {
    loadedCollections: { site_public: true, projects: true, memories: true, journal: true },
  });
  assert.equal(secretBlocked.valid, false);
  assert.ok(secretBlocked.errors.some((e) => /Security block/i.test(e)));
});

test('Option A image reference validator enforces HTTPS or ./assets/images/ paths', () => {
  // Valid HTTPS
  const httpsRes = validateImageReference('https://images.example.com/photo.webp');
  assert.equal(httpsRes.valid, true);
  assert.equal(httpsRes.kind, 'https-url');
  assert.equal(httpsRes.normalized, 'https://images.example.com/photo.webp');

  // Valid repo paths (normalized to ./assets/images/...)
  const repo1 = validateImageReference('./assets/images/memories/trip-01.jpg');
  assert.equal(repo1.valid, true);
  assert.equal(repo1.kind, 'repo-path');
  assert.equal(repo1.normalized, './assets/images/memories/trip-01.jpg');

  const repo2 = validateImageReference('/assets/images/platforms/logo.png');
  assert.equal(repo2.valid, true);
  assert.equal(repo2.normalized, './assets/images/platforms/logo.png');

  const repo3 = validateImageReference('assets/images/cyber-portrait.jpg');
  assert.equal(repo3.valid, true);
  assert.equal(repo3.normalized, './assets/images/cyber-portrait.jpg');

  // Empty handling
  assert.equal(validateImageReference('', { allowEmpty: true }).valid, true);
  assert.equal(validateImageReference('', { allowEmpty: false }).valid, false);

  // Rejected insecure / invalid inputs
  assert.equal(validateImageReference('http://insecure.example.com/photo.jpg').valid, false);
  assert.equal(validateImageReference('javascript:alert(1)').valid, false);
  assert.equal(validateImageReference('data:image/png;base64,AAAA').valid, false);
  assert.equal(validateImageReference('./assets/images/../secret.jpg').valid, false);
  assert.equal(validateImageReference('./assets/images/not-an-image.exe').valid, false);
  assert.equal(validateImageReference('./data/profile.json').valid, false);
});

test('Active frontend has zero Cloud Functions runtime requirements and preserves Firestore collections', () => {
  const adminClientCode = fs.readFileSync(path.resolve('admin/adminApiClient.js'), 'utf-8');
  assert.doesNotMatch(adminClientCode, /uploadAdminImage/);
  assert.doesNotMatch(adminClientCode, /cloudfunctions\.net/);

  const dataServiceCode = fs.readFileSync(path.resolve('assets/js/dataService.js'), 'utf-8');
  assert.match(dataServiceCode, /dataSource:\s*firestoreConnected\s*\?\s*'firestore'\s*:\s*'static-fallback'/);

  const rulesCode = fs.readFileSync(path.resolve('firestore.rules'), 'utf-8');
  assert.match(rulesCode, /match \/admins\/\{uid\}/);
  assert.match(rulesCode, /match \/admin_private\/\{docKey\}/);
  assert.match(rulesCode, /match \/admin_audit\/\{eventId\}/);
  assert.match(rulesCode, /match \/site_public\/\{docKey\}/);
  assert.match(rulesCode, /match \/projects\/\{projectId\}/);
  assert.match(rulesCode, /match \/memories\/\{memoryId\}/);
  assert.match(rulesCode, /match \/journal\/\{postId\}/);
});
