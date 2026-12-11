import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  EmailAuthProvider,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let cachedContextPromise = null;
let cachedAuthInstance = null;

export function handleFirestoreError(error, operationType, path) {
  const currentUser = cachedAuthInstance?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function formatFirebaseAuthError(error) {
  const code = String(error?.code || '');
  switch (code) {
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email address or password.';
    case 'auth/user-disabled':
      return 'This Firebase account has been disabled.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes before trying again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled in Firebase Authentication yet. Enable it in Firebase Console → Authentication → Sign-in method.';
    case 'auth/unauthorized-domain': {
      const host = typeof window !== 'undefined' ? window.location?.hostname : '';
      return host
        ? `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console → Authentication → Settings → Authorized domains.`
        : 'This domain is not authorized in Firebase Authentication.';
    }
    case 'auth/network-request-failed':
      return 'Network error reaching Firebase Authentication. Check your internet connection and retry.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 10 characters with mixed letters, numbers, or symbols.';
    case 'auth/requires-recent-login':
      return 'For security, sign out and sign back in before changing your password.';
    default:
      return error instanceof Error && error.message
        ? error.message
        : 'Authentication request failed.';
  }
}

function createFirestoreInstance(app, databaseId) {
  const settings = {
    experimentalForceLongPolling: true,
    useFetchStreams: false,
  };
  try {
    return databaseId
      ? initializeFirestore(app, settings, databaseId)
      : initializeFirestore(app, settings);
  } catch {
    return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  }
}

async function testConnection(db) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

function withTimeout(promise, ms, timeoutMessage) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(timeoutMessage);
      err.isTimeout = true;
      err.status = 504;
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

function sanitizeDocId(raw, prefix = 'item') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 120);
  return cleaned || `${prefix}-${Date.now().toString(36)}`;
}

function sanitizeSlug(raw, fallbackTitle = '') {
  const base = String(raw || fallbackTitle || 'entry')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 110);
  return base || `post-${Date.now().toString(36)}`;
}

function clampString(val, maxLen) {
  return String(val ?? '').trim().slice(0, maxLen);
}

function sanitizeStringArray(arr, maxLen, maxItemLen) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => clampString(item, maxItemLen))
    .filter(Boolean)
    .slice(0, maxLen);
}

function buildProjectFirestorePayload(entry, uid) {
  const id = sanitizeDocId(entry?.id, 'proj');
  const validStatuses = new Set(['Completed', 'In Progress', 'Planned', 'Archived']);
  const status = validStatuses.has(entry?.status) ? entry.status : 'Completed';
  return {
    id,
    name: clampString(entry?.name || 'Untitled Project', 140) || 'Untitled Project',
    description: clampString(entry?.description || 'Project summary', 4000) || 'Project summary',
    technologies: sanitizeStringArray(entry?.technologies, 20, 60),
    liveUrl: clampString(entry?.liveUrl || '', 500),
    image: clampString(entry?.image || '', 500),
    status,
    featured: Boolean(entry?.featured),
    published: entry?.published !== false,
    order: Number.isFinite(Number(entry?.order)) ? Number(entry.order) : 1,
    authorId: uid,
  };
}

function buildMemoryFirestorePayload(entry, uid) {
  const id = sanitizeDocId(entry?.id, 'mem');
  const status = entry?.status === 'published' ? 'published' : 'draft';
  const rawImages = Array.isArray(entry?.images) ? entry.images.slice(0, 12) : [];
  const images = rawImages.map((img) => {
    if (typeof img === 'string') return clampString(img, 500);
    if (img && typeof img === 'object') {
      return {
        url: clampString(img.url || '', 500),
        alt: clampString(img.alt || '', 240),
      };
    }
    return '';
  }).filter((img) => (typeof img === 'string' ? Boolean(img) : Boolean(img?.url)));

  return {
    id,
    title: clampString(entry?.title || '', 160),
    caption: clampString(entry?.caption || 'Memory entry', 4000) || 'Memory entry',
    images,
    coverImage: clampString(entry?.coverImage || '', 500),
    memoryDate: clampString(entry?.memoryDate || '', 32),
    publishedDate: clampString(entry?.publishedDate || new Date().toISOString(), 64),
    location: clampString(entry?.location || '', 160),
    category: clampString(entry?.category || '', 80),
    tags: sanitizeStringArray(entry?.tags, 15, 50),
    featured: Boolean(entry?.featured),
    status,
    altText: clampString(entry?.altText || '', 240),
    order: Number.isFinite(Number(entry?.order)) ? Number(entry.order) : 1,
    authorId: uid,
  };
}

function buildJournalFirestorePayload(entry, uid) {
  const id = sanitizeDocId(entry?.id, 'post');
  const status = entry?.status === 'published' ? 'published' : 'draft';
  const title = clampString(entry?.title || 'Untitled Note', 180) || 'Untitled Note';
  const content = clampString(entry?.content || title, 40000) || title;
  const excerpt = clampString(entry?.excerpt || content.slice(0, 220) || title, 500) || title;
  return {
    id,
    title,
    slug: sanitizeSlug(entry?.slug, title),
    excerpt,
    content,
    category: clampString(entry?.category || 'Articles', 80),
    tags: sanitizeStringArray(entry?.tags, 12, 50),
    coverImage: clampString(entry?.coverImage || '', 500),
    readingTime: clampString(entry?.readingTime || '2 min read', 32),
    publishedAt: clampString(entry?.publishedAt || new Date().toISOString().slice(0, 10), 64),
    featured: Boolean(entry?.featured),
    status,
    order: Number.isFinite(Number(entry?.order)) ? Number(entry.order) : 1,
    authorId: uid,
  };
}

export async function getFirebaseContext(rootPrefix = '.') {
  if (cachedContextPromise) return cachedContextPromise;

  cachedContextPromise = (async () => {
    const cleanRoot = rootPrefix.replace(/\/+$/, '');
    const cfgUrl = `${cleanRoot}/firebase-applet-config.json`;
    const resp = await fetch(cfgUrl, { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error(`Could not load Firebase config (${resp.status}).`);
    }
    const cfg = await resp.json();
    if (
      !cfg?.projectId ||
      !cfg?.apiKey ||
      !cfg?.authDomain ||
      String(cfg.projectId).includes('remixed-project-id')
    ) {
      throw new Error('Firebase project configuration is not initialized.');
    }

    const app = getApps().length ? getApp() : initializeApp(cfg);
    const auth = getAuth(app);
    cachedAuthInstance = auth;
    const db = createFirestoreInstance(app, cfg.firestoreDatabaseId);

    if (typeof window !== 'undefined') {
      testConnection(db);
    }

    return { app, auth, db, config: cfg };
  })().catch((err) => {
    cachedContextPromise = null;
    throw err;
  });

  return cachedContextPromise;
}

export async function subscribeAuthState(callback, rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  return onAuthStateChanged(auth, callback);
}

export async function signInAdminWithEmailPassword(email, password, rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  try {
    const cred = await signInWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
    return cred.user;
  } catch (err) {
    const friendly = new Error(formatFirebaseAuthError(err));
    friendly.code = err?.code || '';
    throw friendly;
  }
}

export async function sendCurrentUserVerificationEmail(rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in first before sending a verification email.');
  }
  try {
    await sendEmailVerification(user);
  } catch (err) {
    const friendly = new Error(formatFirebaseAuthError(err));
    friendly.code = err?.code || '';
    throw friendly;
  }
}

export async function reloadCurrentUser(rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user) return null;
  await reload(user);
  await user.getIdToken(true);
  return auth.currentUser;
}

export async function sendAdminPasswordReset(email, rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  try {
    await sendPasswordResetEmail(auth, String(email || '').trim());
  } catch (err) {
    const code = String(err?.code || '');
    if (code === 'auth/user-not-found') {
      return;
    }
    const friendly = new Error(formatFirebaseAuthError(err));
    friendly.code = code;
    throw friendly;
  }
}

export async function signOutAdmin(rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  await signOut(auth);
}

export async function getFreshAdminIdToken(forceRefresh = true, rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user) return '';
  return user.getIdToken(forceRefresh);
}

export async function changeSignedInAdminPassword(currentPassword, newPassword, rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error('Administrator session unavailable. Sign in again to change your password.');
  }
  try {
    const credential = EmailAuthProvider.credential(user.email, String(currentPassword || ''));
    await reauthenticateWithCredential(user, credential);
    await updatePassword(user, String(newPassword || ''));
  } catch (err) {
    const friendly = new Error(formatFirebaseAuthError(err));
    friendly.code = err?.code || '';
    throw friendly;
  }
}

/**
 * Verifies administrator authorization directly against Google's server-enforced
 * Firestore Security Rules (/admin_private/workspace requires isAdmin()).
 */
export async function verifyAdminViaFirestore(rootPrefix = '.') {
  const { auth, db } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user) {
    const err = new Error('Administrator sign-in required.');
    err.status = 401;
    throw err;
  }

  await withTimeout(
    user.getIdToken(true),
    12000,
    'Timed out refreshing Firebase authentication token.'
  );

  try {
    await withTimeout(
      getDocFromServer(doc(db, 'admin_private', 'workspace')),
      12000,
      'Timed out verifying administrator permissions with Firestore.'
    );
    return {
      authenticated: true,
      mode: 'firebase-firestore',
      admin: {
        uid: user.uid,
        email: user.email || '',
        emailVerified: Boolean(user.emailVerified),
        allowlistMode: 'Firestore Security Rules (Verified Email/Password)',
      },
      githubConfigured: false,
      githubRepo: 'Firestore Live Database',
      githubBranch: 'Live',
    };
  } catch (err) {
    const code = String(err?.code || '');
    if (code === 'permission-denied') {
      const denied = new Error(
        user.emailVerified
          ? 'This Firebase account is not authorized in Firestore Security Rules.'
          : 'Your administrator email address must be verified before access is granted.'
      );
      denied.status = 403;
      denied.needsEmailVerification = !user.emailVerified;
      throw denied;
    }
    if (code === 'unavailable' || String(err?.message || '').includes('offline')) {
      const offlineErr = new Error(
        'Could not reach Cloud Firestore to verify administrator access. Check your internet connection and retry.'
      );
      offlineErr.status = 503;
      offlineErr.isNetworkError = true;
      throw offlineErr;
    }
    throw err;
  }
}

export async function loadAdminFirestoreWorkspace(rootPrefix = '.') {
  const { db } = await getFirebaseContext(rootPrefix);
  const [siteSnap, projectsSnap, memoriesSnap, journalSnap] = await Promise.all([
    getDocs(query(collection(db, 'site_public'), limit(30))),
    getDocs(query(collection(db, 'projects'), limit(100))),
    getDocs(query(collection(db, 'memories'), limit(200))),
    getDocs(query(collection(db, 'journal'), limit(200))),
  ]);

  const siteDocs = {};
  siteSnap.forEach((snapDoc) => {
    const data = snapDoc.data();
    if (data?.docKey && data?.payload && typeof data.payload === 'object') {
      siteDocs[data.docKey] = data.payload;
    }
  });

  const out = {};
  if (siteDocs.profile) out.profile = siteDocs.profile;
  if (siteDocs.settings) out.settings = siteDocs.settings;
  if (siteDocs.skills) out.skills = siteDocs.skills;
  if (Array.isArray(siteDocs.education?.items)) out.education = siteDocs.education.items;
  if (Array.isArray(siteDocs.achievements?.items)) out.achievements = siteDocs.achievements.items;
  if (Array.isArray(siteDocs.experience?.items)) out.experience = siteDocs.experience.items;
  if (siteDocs.digitalPresence) out.digitalPresence = siteDocs.digitalPresence;

  if (!projectsSnap.empty) {
    out.projects = projectsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  if (!memoriesSnap.empty || Array.isArray(siteDocs.memoriesMeta?.categories)) {
    out.memories = {
      ...(Array.isArray(siteDocs.memoriesMeta?.categories)
        ? { categories: siteDocs.memoriesMeta.categories }
        : {}),
      ...(memoriesSnap.empty
        ? {}
        : { items: memoriesSnap.docs.map((d) => ({ id: d.id, ...d.data() })) }),
    };
  }

  if (!journalSnap.empty || Array.isArray(siteDocs.journalMeta?.categories)) {
    out.journal = {
      ...(Array.isArray(siteDocs.journalMeta?.categories)
        ? { categories: siteDocs.journalMeta.categories }
        : {}),
      ...(journalSnap.empty
        ? {}
        : { items: journalSnap.docs.map((d) => ({ id: d.id, ...d.data() })) }),
    };
  }

  return out;
}

export async function saveFirestoreSiteDoc(docKey, payload, rootPrefix = '.') {
  const { auth, db } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required.');

  const safePayload =
    Array.isArray(payload) ? { items: payload } : payload && typeof payload === 'object' ? payload : {};
  const ref = doc(db, 'site_public', docKey);

  try {
    const existing = await getDocFromServer(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        payload: safePayload,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        docKey,
        payload: safePayload,
        updatedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `site_public/${docKey}`);
  }
}

export async function saveFirestoreCollectionDoc(collectionName, entry, rootPrefix = '.') {
  const { auth, db } = await getFirebaseContext(rootPrefix);
  const user = auth.currentUser;
  if (!user) throw new Error('Administrator sign-in required.');

  let normalized;
  if (collectionName === 'projects') {
    normalized = buildProjectFirestorePayload(entry, user.uid);
  } else if (collectionName === 'memories') {
    normalized = buildMemoryFirestorePayload(entry, user.uid);
  } else if (collectionName === 'journal') {
    normalized = buildJournalFirestorePayload(entry, user.uid);
  } else {
    throw new Error(`Unsupported Firestore collection: ${collectionName}`);
  }

  const ref = doc(db, collectionName, normalized.id);
  try {
    const existing = await getDocFromServer(ref);
    if (existing.exists()) {
      const { id: _ignoreId, ...mutableFields } = normalized;
      await updateDoc(ref, {
        ...mutableFields,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...normalized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${collectionName}/${normalized.id}`);
  }
}

export async function deleteFirestoreCollectionDoc(collectionName, docId, rootPrefix = '.') {
  const { db } = await getFirebaseContext(rootPrefix);
  const safeId = sanitizeDocId(docId);
  try {
    await deleteDoc(doc(db, collectionName, safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${collectionName}/${safeId}`);
  }
}

export async function recordFirestoreAuditEvent(action, detail = '', rootPrefix = '.') {
  try {
    const { auth, db } = await getFirebaseContext(rootPrefix);
    const user = auth.currentUser;
    if (!user) return;
    const id = `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    await setDoc(doc(db, 'admin_audit', id), {
      id,
      action: clampString(action || 'admin_event', 80),
      actorUid: user.uid,
      detail: clampString(detail || '', 500),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking audit logging
  }
}

export async function loadFirestoreAuditEvents(limitCount = 25, rootPrefix = '.') {
  const { db } = await getFirebaseContext(rootPrefix);
  const snap = await getDocs(
    query(collection(db, 'admin_audit'), orderBy('createdAt', 'desc'), limit(limitCount))
  );
  return snap.docs.map((d) => {
    const data = d.data();
    const ts = data?.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString();
    return {
      id: data.id || d.id,
      timestamp: ts,
      type: data.action || 'admin_event',
      outcome: 'allowed',
      detail: data.detail || '',
    };
  });
}

/**
 * Loads publicly published portfolio data from Firestore using bounded queries
 * that strictly match security rule public boundaries.
 */
export async function loadPublicFirestoreBundle(rootPrefix = '.') {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      connected: false,
      siteDocs: {},
      projects: null,
      memories: null,
      journal: null,
    };
  }

  try {
    const { db } = await getFirebaseContext(rootPrefix);

    const [siteSnap, projectsSnap, memoriesSnap, journalSnap] = await withTimeout(
      Promise.all([
        getDocs(query(collection(db, 'site_public'), limit(30))).catch(() => null),
        getDocs(query(collection(db, 'projects'), where('published', '==', true), limit(50))).catch(() => null),
        getDocs(query(collection(db, 'memories'), where('status', '==', 'published'), limit(100))).catch(() => null),
        getDocs(query(collection(db, 'journal'), where('status', '==', 'published'), limit(100))).catch(() => null),
      ]),
      6500,
      'Firestore public data fetch timed out.'
    );

    const siteDocs = {};
    if (siteSnap) {
      siteSnap.forEach((snapDoc) => {
        const data = snapDoc.data();
        if (data?.docKey && data?.payload) {
          siteDocs[data.docKey] = data.payload;
        }
      });
    }

    const projects = projectsSnap ? projectsSnap.docs.map((d) => ({ id: d.id, ...d.data() })) : null;
    const memories = memoriesSnap ? memoriesSnap.docs.map((d) => ({ id: d.id, ...d.data() })) : null;
    const journal = journalSnap ? journalSnap.docs.map((d) => ({ id: d.id, ...d.data() })) : null;
    const anySucceeded = Boolean(siteSnap || projectsSnap || memoriesSnap || journalSnap);

    return {
      connected: anySucceeded,
      siteDocs,
      projects,
      memories,
      journal,
    };
  } catch {
    return {
      connected: false,
      siteDocs: {},
      projects: null,
      memories: null,
      journal: null,
    };
  }
}
