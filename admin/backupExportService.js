/**
 * Secure Manual Public JSON & ZIP Backup Service (Option A — Firestore Primary CMS)
 *
 * Security invariants:
 * - Exports ONLY public-safe, published portfolio content matching existing /data/*.json schemas.
 * - Strictly excludes drafts/unpublished Projects, Memories, Journal, and hidden Digital Presence items.
 * - Strictly excludes private Firestore collections (admins, admin_private, admin_audit).
 * - Strips internal metadata & secret-like keys recursively and verifies serialized JSON against secret patterns.
 * - Generates standards-compliant Store ZIP archives (CRC-32 + UTF-8) with zero external dependencies.
 */

export const BACKUP_SCHEMA_VERSION = '1.0.0';
export const BACKUP_FORMAT_VERSION = 'option-a-firestore-public-v1';

const BLOCKED_KEY_PATTERN =
  /^(authorId|updatedBy|createdAt|updatedAt|uid|adminUid|admins|admin_private|admin_audit|password|passwordHash|secret|token|idToken|refreshToken|accessToken|apiKey|privateKey|clientSecret|githubToken|firebaseConfig|sessionId|cookie|authorization)$/i;

const SECRET_VALUE_PATTERNS = [
  /ghp_[A-Za-z0-9]{16,}/,
  /github_pat_[A-Za-z0-9_]{16,}/,
  /gho_[A-Za-z0-9]{16,}/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /AIza[0-9A-Za-z\-_]{25,}/,
];

function stripPrivateFields(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripPrivateFields(item));
  }
  if (value && typeof value === 'object') {
    // Strip Firestore Timestamp instances cleanly
    if (typeof value.toDate === 'function' || ('seconds' in value && 'nanoseconds' in value)) {
      return undefined;
    }
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (BLOCKED_KEY_PATTERN.test(key)) continue;
      const cleaned = stripPrivateFields(val);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    return out;
  }
  return value;
}

function containsSensitiveSecret(serialized) {
  return SECRET_VALUE_PATTERNS.some((re) => re.test(serialized));
}

function sanitizePublicContact(contact = {}) {
  const safe = stripPrivateFields(contact || {});
  return {
    enabled: safe.enabled !== false,
    formspreeEndpoint: typeof safe.formspreeEndpoint === 'string' ? safe.formspreeEndpoint.trim() : '',
    successMessage: typeof safe.successMessage === 'string' ? safe.successMessage : '',
    errorMessage: typeof safe.errorMessage === 'string' ? safe.errorMessage : '',
  };
}

function sanitizePublicSettings(settings = {}) {
  const safe = stripPrivateFields(settings || {});
  return {
    siteTitle: typeof safe.siteTitle === 'string' ? safe.siteTitle : '',
    seoDescription: typeof safe.seoDescription === 'string' ? safe.seoDescription : '',
    defaultTheme: safe.defaultTheme === 'light' ? 'light' : 'dark',
    favicon: typeof safe.favicon === 'string' && safe.favicon ? safe.favicon : './favicon.svg',
    footerText: typeof safe.footerText === 'string' ? safe.footerText : '',
    sectionVisibility:
      safe.sectionVisibility && typeof safe.sectionVisibility === 'object'
        ? safe.sectionVisibility
        : {},
    contact: sanitizePublicContact(safe.contact || {}),
  };
}

function sanitizePublicProfile(profile = {}) {
  const safe = stripPrivateFields(profile || {});
  return {
    name: typeof safe.name === 'string' ? safe.name : '',
    title: typeof safe.title === 'string' ? safe.title : '',
    location: typeof safe.location === 'string' ? safe.location : '',
    headline: typeof safe.headline === 'string' ? safe.headline : '',
    shortIntro: typeof safe.shortIntro === 'string' ? safe.shortIntro : '',
    bio: typeof safe.bio === 'string' ? safe.bio : '',
    interests: Array.isArray(safe.interests) ? safe.interests.map(String) : [],
    email: typeof safe.email === 'string' ? safe.email : '',
    photo: typeof safe.photo === 'string' ? safe.photo : '',
    socialLinks: Array.isArray(safe.socialLinks)
      ? safe.socialLinks
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({
            id: String(item.id || ''),
            label: String(item.label || ''),
            url: String(item.url || ''),
          }))
      : [],
  };
}

function sanitizePublicProjects(projects = []) {
  const list = Array.isArray(projects) ? projects : [];
  return list
    .filter((p) => p && typeof p === 'object' && p.published === true)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((p) => stripPrivateFields(p));
}

function sanitizePublicMemories(memories = {}) {
  const rawItems = Array.isArray(memories?.items) ? memories.items : [];
  const publishedItems = rawItems
    .filter((m) => m && typeof m === 'object' && m.status === 'published')
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((m) => stripPrivateFields(m));
  return {
    categories: Array.isArray(memories?.categories) ? memories.categories.map(String) : [],
    items: publishedItems,
  };
}

function sanitizePublicJournal(journal = {}) {
  const rawItems = Array.isArray(journal?.items) ? journal.items : [];
  const publishedItems = rawItems
    .filter((j) => j && typeof j === 'object' && j.status === 'published')
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((j) => stripPrivateFields(j));
  return {
    categories: Array.isArray(journal?.categories) ? journal.categories.map(String) : [],
    items: publishedItems,
  };
}

function sanitizePublicDigitalPresence(dp = {}) {
  const rawItems = Array.isArray(dp?.items) ? dp.items : [];
  const visibleItems = rawItems
    .filter((item) => item && typeof item === 'object' && item.visible !== false)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((item) => stripPrivateFields(item));
  return {
    categories: Array.isArray(dp?.categories) ? dp.categories.map(String) : [],
    items: visibleItems,
  };
}

function sanitizePublicSkills(skills = {}) {
  const rawItems = Array.isArray(skills?.items) ? skills.items : [];
  return {
    categories: Array.isArray(skills?.categories) ? skills.categories.map(String) : [],
    items: rawItems
      .filter((item) => item && typeof item === 'object')
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      .map((item) => stripPrivateFields(item)),
  };
}

function sanitizePublicList(items = []) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => stripPrivateFields(item));
}

/**
 * Builds and strictly validates all public-safe backup files and manifest.
 */
export function buildValidatedPublicBackup(
  rawData,
  { loadedCollections = null, exportedAt = new Date().toISOString() } = {}
) {
  const errors = [];
  const warnings = [];

  if (!rawData || typeof rawData !== 'object') {
    return {
      valid: false,
      errors: ['Workspace data has not loaded from Firestore yet. Refresh data and try again.'],
      warnings: [],
      files: [],
      manifest: null,
      summary: null,
    };
  }

  if (loadedCollections) {
    const requiredCols = ['site_public', 'projects', 'memories', 'journal'];
    for (const col of requiredCols) {
      if (loadedCollections[col] !== true) {
        errors.push(`Firestore collection "${col}" did not load cleanly. Refresh workspace before exporting.`);
      }
    }
  }

  const profile = sanitizePublicProfile(rawData.profile);
  const settings = sanitizePublicSettings(rawData.settings);
  const contactOnly = sanitizePublicContact(rawData.settings?.contact || {});
  const projects = sanitizePublicProjects(rawData.projects);
  const skills = sanitizePublicSkills(rawData.skills);
  const education = sanitizePublicList(rawData.education);
  const achievements = sanitizePublicList(rawData.achievements);
  const experience = sanitizePublicList(rawData.experience);
  const memories = sanitizePublicMemories(rawData.memories);
  const journal = sanitizePublicJournal(rawData.journal);
  const digitalPresence = sanitizePublicDigitalPresence(rawData.digitalPresence);

  // Schema & required field validation
  if (!profile.name) {
    errors.push('Profile is missing required field "name".');
  }
  if (!settings.siteTitle) {
    warnings.push('Website settings "siteTitle" is empty; fill it in Website Settings before publishing.');
  }

  for (const p of projects) {
    if (!p.id || !p.name) {
      errors.push('A published project record is missing required "id" or "name".');
      break;
    }
  }
  for (const m of memories.items) {
    if (!m.id || !m.caption) {
      errors.push('A published memory record is missing required "id" or "caption".');
      break;
    }
  }
  for (const j of journal.items) {
    if (!j.id || !j.title || !j.slug) {
      errors.push('A published journal record is missing required "id", "title", or "slug".');
      break;
    }
  }

  const excludedDrafts = {
    projects: (Array.isArray(rawData.projects) ? rawData.projects : []).filter((p) => !p || p.published !== true).length,
    memories: (Array.isArray(rawData.memories?.items) ? rawData.memories.items : []).filter((m) => !m || m.status !== 'published').length,
    journal: (Array.isArray(rawData.journal?.items) ? rawData.journal.items : []).filter((j) => !j || j.status !== 'published').length,
    digitalPresenceHidden: (Array.isArray(rawData.digitalPresence?.items) ? rawData.digitalPresence.items : []).filter((d) => !d || d.visible === false).length,
  };

  const fileDefs = [
    {
      key: 'profile',
      label: 'Profile & Identity',
      filename: 'profile.json',
      repoPath: 'data/profile.json',
      recordCount: profile.name ? 1 : 0,
      includeInZip: true,
      data: profile,
    },
    {
      key: 'projects',
      label: 'Published Projects',
      filename: 'projects.json',
      repoPath: 'data/projects.json',
      recordCount: projects.length,
      includeInZip: true,
      data: projects,
    },
    {
      key: 'skills',
      label: 'Technical Skills',
      filename: 'skills.json',
      repoPath: 'data/skills.json',
      recordCount: skills.items.length,
      includeInZip: true,
      data: skills,
    },
    {
      key: 'education',
      label: 'Education',
      filename: 'education.json',
      repoPath: 'data/education.json',
      recordCount: education.length,
      includeInZip: true,
      data: education,
    },
    {
      key: 'achievements',
      label: 'Achievements',
      filename: 'achievements.json',
      repoPath: 'data/achievements.json',
      recordCount: achievements.length,
      includeInZip: true,
      data: achievements,
    },
    {
      key: 'experience',
      label: 'Experience',
      filename: 'experience.json',
      repoPath: 'data/experience.json',
      recordCount: experience.length,
      includeInZip: true,
      data: experience,
    },
    {
      key: 'memories',
      label: 'Published Memories',
      filename: 'memories.json',
      repoPath: 'data/memories.json',
      recordCount: memories.items.length,
      includeInZip: true,
      data: memories,
    },
    {
      key: 'journal',
      label: 'Published Journal',
      filename: 'journal.json',
      repoPath: 'data/journal.json',
      recordCount: journal.items.length,
      includeInZip: true,
      data: journal,
    },
    {
      key: 'digitalPresence',
      label: 'Digital Presence (Public)',
      filename: 'digitalPresence.json',
      repoPath: 'data/digitalPresence.json',
      recordCount: digitalPresence.items.length,
      includeInZip: true,
      data: digitalPresence,
    },
    {
      key: 'settings',
      label: 'Website & Contact Settings',
      filename: 'settings.json',
      repoPath: 'data/settings.json',
      recordCount: 1,
      includeInZip: true,
      data: settings,
    },
    {
      key: 'contact',
      label: 'Contact Settings (Standalone Extract)',
      filename: 'contact-settings.json',
      repoPath: 'Stored inside data/settings.json ("contact" key)',
      recordCount: 1,
      includeInZip: false,
      data: contactOnly,
    },
  ];

  const files = fileDefs.map((def) => {
    let jsonText = '';
    try {
      jsonText = JSON.stringify(def.data, null, 2) + '\n';
      JSON.parse(jsonText);
    } catch {
      errors.push(`Failed to serialize valid JSON for ${def.filename}.`);
    }

    if (jsonText && containsSensitiveSecret(jsonText)) {
      errors.push(
        `Security block: detected credential-like token in ${def.filename}. Remove sensitive tokens before exporting.`
      );
    }

    return {
      ...def,
      jsonText,
      bytes: new TextEncoder().encode(jsonText).length,
    };
  });

  const zipFiles = files.filter((f) => f.includeInZip);
  const recordCounts = {};
  for (const f of zipFiles) {
    recordCounts[f.key] = f.recordCount;
  }

  const manifest = {
    exportedAt,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    backupFormatVersion: BACKUP_FORMAT_VERSION,
    publishedContentStatus: 'published-only',
    sourceOfTruth: 'firebase-firestore',
    exportedCollections: zipFiles.map((f) => ({
      collection: f.key,
      filename: f.filename,
      repositoryPath: f.repoPath,
      recordCount: f.recordCount,
    })),
    recordCounts,
    excludedCounts: excludedDrafts,
    excludedPrivateCollections: ['admins', 'admin_private', 'admin_audit'],
    securityGuarantee:
      'Public-safe published portfolio data only. Drafts, private admin records, UIDs, audit logs, tokens, and secrets are strictly excluded.',
  };

  const summary = {
    exportedAt,
    totalFiles: zipFiles.length,
    totalPublishedRecords:
      projects.length +
      skills.items.length +
      education.length +
      achievements.length +
      experience.length +
      memories.items.length +
      journal.items.length +
      digitalPresence.items.length,
    excludedDraftsTotal:
      excludedDrafts.projects +
      excludedDrafts.memories +
      excludedDrafts.journal +
      excludedDrafts.digitalPresenceHidden,
    excludedDrafts,
    recordCounts,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    files,
    manifest,
    summary,
  };
}

/* --------------------------------------------------------------------------
 * Pure-JS Standards-Compliant ZIP Archive Builder (Store / Method 0 + CRC32)
 * Zero external dependencies — works in Android Chrome, iOS, macOS, Windows, Linux
 * -------------------------------------------------------------------------- */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getUTCFullYear());
  const dosDate = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  return { dosTime, dosDate };
}

/**
 * Builds a valid ZIP binary (Uint8Array) from an array of { name: string, content: string | Uint8Array }.
 */
export function buildZipArchive(entries, now = new Date()) {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = toDosTimeDate(now);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = String(entry.name || '').replace(/^\/+/, '');
    const nameBytes = encoder.encode(cleanName);
    const dataBytes =
      entry.content instanceof Uint8Array ? entry.content : encoder.encode(String(entry.content || ''));
    const checksum = crc32(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression method: 0 (store)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // method: store
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk number start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralStart, true);
  ev.setUint16(20, 0, true);

  const totalBytes = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const part of localParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  output.set(eocd, cursor);

  return output;
}

export function buildPublicBackupZipBytes(backupResult) {
  if (!backupResult || !backupResult.valid) {
    const reason = backupResult?.errors?.[0] || 'Backup validation failed.';
    throw new Error(reason);
  }

  const zipFiles = backupResult.files.filter((f) => f.includeInZip);
  const manifestJson = JSON.stringify(backupResult.manifest, null, 2) + '\n';
  const readmeText = [
    'PORTFOLIO PUBLIC BACKUP ARCHIVE (OPTION A — FIRESTORE PRIMARY CMS)',
    `Exported At: ${backupResult.manifest.exportedAt}`,
    `Schema Version: ${backupResult.manifest.schemaVersion}`,
    '',
    'CONTENTS:',
    '- data/*.json : Public, published portfolio content matching your repository /data/ folder.',
    '- backup-manifest.json : Export metadata and record counts.',
    '',
    'SECURITY NOTE:',
    '- Drafts, unpublished items, admins, admin_private, admin_audit, tokens, and secrets are EXCLUDED.',
    '- These files are safe to commit manually to your public GitHub repository /data/ folder.',
    '',
    'MANUAL GITHUB UPLOAD STEPS:',
    '1. Unzip this archive.',
    '2. Open your portfolio GitHub repository -> navigate to the data/ folder.',
    '3. Upload and replace the JSON files you want to back up.',
    '4. Commit the changes to your repository branch.',
    '',
  ].join('\n');

  const entries = [
    ...zipFiles.map((f) => ({ name: f.repoPath, content: f.jsonText })),
    { name: 'backup-manifest.json', content: manifestJson },
    { name: 'README-BACKUP.txt', content: readmeText },
  ];

  return buildZipArchive(entries, new Date(backupResult.manifest.exportedAt));
}
