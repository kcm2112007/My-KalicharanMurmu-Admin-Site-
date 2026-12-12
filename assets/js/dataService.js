import { loadPublicFirestoreBundle } from './firebaseClient.js';

export function isSafeHttpOrRelativeUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  if (/^assets\/[a-zA-Z0-9_.\-/]+$/.test(trimmed) && !trimmed.includes('..')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export function resolveAssetUrl(url, rootPrefix = '.') {
  if (!isSafeHttpOrRelativeUrl(url)) return '';
  const trimmed = url.trim();
  const cleanPrefix = rootPrefix.replace(/\/+$/, '');
  if (trimmed.startsWith('./')) {
    return `${cleanPrefix}/${trimmed.slice(2)}`;
  }
  if (trimmed.startsWith('assets/')) {
    return `${cleanPrefix}/${trimmed}`;
  }
  return trimmed;
}

async function fetchJson(path, fallback, { cacheBust = true } = {}) {
  try {
    const sep = path.includes('?') ? '&' : '?';
    const requestUrl = cacheBust ? `${path}${sep}v=${Date.now()}` : path;
    const response = await fetch(requestUrl, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch ${path}: ${response.status}`);
    }
    return await response.json();
  } catch (err) {
    console.warn(`[dataService] Falling back for ${path}:`, err);
    return fallback;
  }
}

function deriveRootFromDataPath(basePath) {
  return basePath.startsWith('../') ? '..' : '.';
}

export async function loadMemoriesData(basePath = './data', options = {}) {
  const rootPrefix = deriveRootFromDataPath(basePath);
  const remote = options.skipFirestore ? null : await loadPublicFirestoreBundle(rootPrefix);

  if (remote?.connected) {
    const remoteItems = Array.isArray(remote.memories)
      ? remote.memories.filter((m) => m && m.status === 'published')
      : [];
    const remoteCategories = Array.isArray(remote.siteDocs?.memoriesMeta?.categories)
      ? remote.siteDocs.memoriesMeta.categories
      : null;

    if (remoteCategories) {
      return {
        categories: remoteCategories,
        items: remoteItems,
        dataSource: 'firestore',
      };
    }

    const fallbackMeta = await fetchJson(`${basePath}/memories.json`, { categories: [], items: [] }, options);
    return {
      categories: Array.isArray(fallbackMeta?.categories) ? fallbackMeta.categories : [],
      items: remoteItems,
      dataSource: 'firestore',
    };
  }

  const data = await fetchJson(`${basePath}/memories.json`, { categories: [], items: [] }, options);
  return {
    categories: Array.isArray(data?.categories) ? data.categories : [],
    items: Array.isArray(data?.items) ? data.items.filter((m) => m && m.status === 'published') : [],
    dataSource: 'static-fallback',
  };
}

export async function loadJournalData(basePath = './data', options = {}) {
  const rootPrefix = deriveRootFromDataPath(basePath);
  const remote = options.skipFirestore ? null : await loadPublicFirestoreBundle(rootPrefix);

  if (remote?.connected) {
    const remoteItems = Array.isArray(remote.journal)
      ? remote.journal.filter((j) => j && j.status === 'published')
      : [];
    const remoteCategories = Array.isArray(remote.siteDocs?.journalMeta?.categories)
      ? remote.siteDocs.journalMeta.categories
      : null;

    if (remoteCategories) {
      return {
        categories: remoteCategories,
        items: remoteItems,
        dataSource: 'firestore',
      };
    }

    const fallbackMeta = await fetchJson(`${basePath}/journal.json`, { categories: [], items: [] }, options);
    return {
      categories: Array.isArray(fallbackMeta?.categories) ? fallbackMeta.categories : [],
      items: remoteItems,
      dataSource: 'firestore',
    };
  }

  const data = await fetchJson(`${basePath}/journal.json`, { categories: [], items: [] }, options);
  return {
    categories: Array.isArray(data?.categories) ? data.categories : [],
    items: Array.isArray(data?.items) ? data.items.filter((j) => j && j.status === 'published') : [],
    dataSource: 'static-fallback',
  };
}

export async function loadDigitalPresenceData(basePath = './data', options = {}) {
  const rootPrefix = deriveRootFromDataPath(basePath);
  const remote = options.skipFirestore ? null : await loadPublicFirestoreBundle(rootPrefix);
  const remoteDp = remote?.siteDocs?.digitalPresence;

  if (remote?.connected && remoteDp && Array.isArray(remoteDp.items)) {
    return {
      categories: Array.isArray(remoteDp.categories) ? remoteDp.categories : [],
      items: remoteDp.items,
      dataSource: 'firestore',
    };
  }

  const data = await fetchJson(`${basePath}/digitalPresence.json`, { categories: [], items: [] }, options);
  return {
    categories: Array.isArray(data?.categories) ? data.categories : [],
    items: Array.isArray(data?.items) ? data.items : [],
    dataSource: remote?.connected ? 'firestore-partial' : 'static-fallback',
  };
}

export async function loadPortfolioData(basePath = './data', options = {}) {
  const rootPrefix = deriveRootFromDataPath(basePath);

  const [
    profileJson,
    projectsJson,
    skillsJson,
    educationJson,
    achievementsJson,
    experienceJson,
    memoriesJson,
    journalJson,
    digitalPresenceJson,
    settingsJson,
    remote,
  ] = await Promise.all([
    fetchJson(`${basePath}/profile.json`, {}, options),
    fetchJson(`${basePath}/projects.json`, [], options),
    fetchJson(`${basePath}/skills.json`, { categories: [], items: [] }, options),
    fetchJson(`${basePath}/education.json`, [], options),
    fetchJson(`${basePath}/achievements.json`, [], options),
    fetchJson(`${basePath}/experience.json`, [], options),
    fetchJson(`${basePath}/memories.json`, { categories: [], items: [] }, options),
    fetchJson(`${basePath}/journal.json`, { categories: [], items: [] }, options),
    fetchJson(`${basePath}/digitalPresence.json`, { categories: [], items: [] }, options),
    fetchJson(`${basePath}/settings.json`, {}, options),
    options.skipFirestore ? Promise.resolve(null) : loadPublicFirestoreBundle(rootPrefix),
  ]);

  const firestoreConnected = Boolean(remote?.connected);
  const siteDocs = remote?.siteDocs || {};
  const hasRemoteObj = (obj) => Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);

  // Authoritative Firestore documents win without merging stale static arrays over live edits.
  // Static /data/*.json files act strictly as initial baseline or offline fallback when Firestore is unreachable.
  const profile = hasRemoteObj(siteDocs.profile)
    ? siteDocs.profile
    : (profileJson || {});
  const settings = hasRemoteObj(siteDocs.settings)
    ? {
        ...(settingsJson || {}),
        ...siteDocs.settings,
        sectionVisibility: {
          ...(settingsJson?.sectionVisibility || {}),
          ...(siteDocs.settings?.sectionVisibility || {}),
        },
        contact: {
          ...(settingsJson?.contact || {}),
          ...(siteDocs.settings?.contact || {}),
        },
      }
    : (settingsJson || {});
  const skills = hasRemoteObj(siteDocs.skills) && Array.isArray(siteDocs.skills.items)
    ? siteDocs.skills
    : (skillsJson && Array.isArray(skillsJson.items) ? skillsJson : { categories: [], items: [] });
  const education = Array.isArray(siteDocs.education?.items)
    ? siteDocs.education.items
    : (Array.isArray(educationJson) ? educationJson : []);
  const achievements = Array.isArray(siteDocs.achievements?.items)
    ? siteDocs.achievements.items
    : (Array.isArray(achievementsJson) ? achievementsJson : []);
  const experience = Array.isArray(siteDocs.experience?.items)
    ? siteDocs.experience.items
    : (Array.isArray(experienceJson) ? experienceJson : []);
  const digitalPresence = hasRemoteObj(siteDocs.digitalPresence) && Array.isArray(siteDocs.digitalPresence.items)
    ? siteDocs.digitalPresence
    : (digitalPresenceJson && Array.isArray(digitalPresenceJson.items) ? digitalPresenceJson : { categories: [], items: [] });

  // Strict public isolation: drafts are always stripped from public views.
  // When Firestore is connected and returned the collection snapshot (even if empty),
  // Firestore is authoritative — never resurrect stale static fallback entries.
  const publicJsonProjects = Array.isArray(projectsJson)
    ? projectsJson.filter((p) => p && p.published !== false)
    : [];
  const projects = firestoreConnected && Array.isArray(remote?.projects)
    ? remote.projects.filter((p) => p && p.published === true)
    : publicJsonProjects;

  const publicJsonMemories = Array.isArray(memoriesJson?.items)
    ? memoriesJson.items.filter((m) => m && m.status === 'published')
    : [];
  const remoteMemCategories = Array.isArray(siteDocs.memoriesMeta?.categories)
    ? siteDocs.memoriesMeta.categories
    : [];
  const memories = {
    categories: remoteMemCategories.length > 0
      ? remoteMemCategories
      : (Array.isArray(memoriesJson?.categories) ? memoriesJson.categories : []),
    items: firestoreConnected && Array.isArray(remote?.memories)
      ? remote.memories.filter((m) => m && m.status === 'published')
      : publicJsonMemories,
  };

  const publicJsonJournal = Array.isArray(journalJson?.items)
    ? journalJson.items.filter((j) => j && j.status === 'published')
    : [];
  const remoteJournalCategories = Array.isArray(siteDocs.journalMeta?.categories)
    ? siteDocs.journalMeta.categories
    : [];
  const journal = {
    categories: remoteJournalCategories.length > 0
      ? remoteJournalCategories
      : (Array.isArray(journalJson?.categories) ? journalJson.categories : []),
    items: firestoreConnected && Array.isArray(remote?.journal)
      ? remote.journal.filter((j) => j && j.status === 'published')
      : publicJsonJournal,
  };

  return {
    profile,
    projects,
    skills,
    education,
    achievements,
    experience,
    memories,
    journal,
    digitalPresence,
    settings,
    firestoreConnected,
    dataSource: firestoreConnected ? 'firestore' : 'static-fallback',
  };
}
