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
  const [data, remote] = await Promise.all([
    fetchJson(`${basePath}/memories.json`, { categories: [], items: [] }, options),
    options.skipFirestore ? Promise.resolve(null) : loadPublicFirestoreBundle(deriveRootFromDataPath(basePath)),
  ]);

  const jsonItems = Array.isArray(data?.items)
    ? data.items.filter((m) => m && m.status === 'published')
    : [];
  const remoteItems = Array.isArray(remote?.memories)
    ? remote.memories.filter((m) => m && m.status === 'published')
    : [];
  const remoteCategories = Array.isArray(remote?.siteDocs?.memoriesMeta?.categories)
    ? remote.siteDocs.memoriesMeta.categories
    : [];

  return {
    categories: remoteCategories.length > 0
      ? remoteCategories
      : (Array.isArray(data?.categories) ? data.categories : []),
    items: remoteItems.length > 0 ? remoteItems : jsonItems,
  };
}

export async function loadJournalData(basePath = './data', options = {}) {
  const [data, remote] = await Promise.all([
    fetchJson(`${basePath}/journal.json`, { categories: [], items: [] }, options),
    options.skipFirestore ? Promise.resolve(null) : loadPublicFirestoreBundle(deriveRootFromDataPath(basePath)),
  ]);

  const jsonItems = Array.isArray(data?.items)
    ? data.items.filter((j) => j && j.status === 'published')
    : [];
  const remoteItems = Array.isArray(remote?.journal)
    ? remote.journal.filter((j) => j && j.status === 'published')
    : [];
  const remoteCategories = Array.isArray(remote?.siteDocs?.journalMeta?.categories)
    ? remote.siteDocs.journalMeta.categories
    : [];

  return {
    categories: remoteCategories.length > 0
      ? remoteCategories
      : (Array.isArray(data?.categories) ? data.categories : []),
    items: remoteItems.length > 0 ? remoteItems : jsonItems,
  };
}

export async function loadDigitalPresenceData(basePath = './data', options = {}) {
  const data = await fetchJson(`${basePath}/digitalPresence.json`, { categories: [], items: [] }, options);
  return {
    categories: Array.isArray(data?.categories) ? data.categories : [],
    items: Array.isArray(data?.items) ? data.items : [],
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

  const siteDocs = remote?.siteDocs || {};
  const hasRemoteObj = (obj) => Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);

  // Prefer live Firestore documents saved from /admin/, falling back seamlessly to static /data/*.json
  const profile = hasRemoteObj(siteDocs.profile)
    ? { ...(profileJson || {}), ...siteDocs.profile }
    : (profileJson || {});
  const settings = hasRemoteObj(siteDocs.settings)
    ? { ...(settingsJson || {}), ...siteDocs.settings }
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

  // Strict public isolation: drafts are always stripped from public views
  const publicJsonProjects = Array.isArray(projectsJson)
    ? projectsJson.filter((p) => p && p.published !== false)
    : [];
  const remoteProjects = Array.isArray(remote?.projects)
    ? remote.projects.filter((p) => p && p.published === true)
    : [];
  const projects = remoteProjects.length > 0 ? remoteProjects : publicJsonProjects;

  const publicJsonMemories = Array.isArray(memoriesJson?.items)
    ? memoriesJson.items.filter((m) => m && m.status === 'published')
    : [];
  const remoteMemories = Array.isArray(remote?.memories)
    ? remote.memories.filter((m) => m && m.status === 'published')
    : [];
  const remoteMemCategories = Array.isArray(siteDocs.memoriesMeta?.categories)
    ? siteDocs.memoriesMeta.categories
    : [];
  const memories = {
    categories: remoteMemCategories.length > 0
      ? remoteMemCategories
      : (Array.isArray(memoriesJson?.categories) ? memoriesJson.categories : []),
    items: remoteMemories.length > 0 ? remoteMemories : publicJsonMemories,
  };

  const publicJsonJournal = Array.isArray(journalJson?.items)
    ? journalJson.items.filter((j) => j && j.status === 'published')
    : [];
  const remoteJournal = Array.isArray(remote?.journal)
    ? remote.journal.filter((j) => j && j.status === 'published')
    : [];
  const remoteJournalCategories = Array.isArray(siteDocs.journalMeta?.categories)
    ? siteDocs.journalMeta.categories
    : [];
  const journal = {
    categories: remoteJournalCategories.length > 0
      ? remoteJournalCategories
      : (Array.isArray(journalJson?.categories) ? journalJson.categories : []),
    items: remoteJournal.length > 0 ? remoteJournal : publicJsonJournal,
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
    firestoreConnected: Boolean(remote?.connected),
  };
}
