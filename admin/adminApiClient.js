import {
  changeSignedInAdminPassword,
  deleteFirestoreCollectionDoc,
  getFirebaseContext,
  loadAdminFirestoreWorkspace,
  loadFirestoreAuditEvents,
  recordFirestoreAuditEvent,
  reloadCurrentUser,
  saveFirestoreCollectionDoc,
  saveFirestoreSiteDoc,
  sendAdminPasswordReset,
  sendCurrentUserVerificationEmail,
  signInAdminWithEmailPassword,
  signOutAdmin,
  subscribeAuthState,
  verifyAdminViaFirestore,
} from '../assets/js/firebaseClient.js';

/**
 * Option A Admin Data Client — Pure Firebase Auth + Cloud Firestore CMS
 *
 * Runs directly on GitHub Pages + Firebase Spark plan with zero Cloud Functions,
 * zero Node.js server dependency, and zero GitHub tokens in the browser.
 */

export async function initializeAdminClient() {
  let firebaseReady = false;
  let configError = '';

  try {
    await getFirebaseContext('..');
    firebaseReady = true;
  } catch (err) {
    configError = err instanceof Error ? err.message : 'Could not initialize Firebase.';
  }

  const missingItems = [];
  if (!firebaseReady) {
    missingItems.push(configError || 'Valid Firebase web config in firebase-applet-config.json');
  }

  return {
    firebaseReady,
    cloudFunctionsConfigured: false,
    adminApiUrl: '',
    mode: 'firebase-firestore',
    missingItems,
  };
}

export function getResolvedAdminApiUrl() {
  return '';
}

export function isCloudFunctionsEnabled() {
  return false;
}

export async function observeAdminAuthState(callback) {
  return subscribeAuthState(callback, '..');
}

export async function verifyCurrentAdminSession() {
  const result = await verifyAdminViaFirestore('..');
  await recordFirestoreAuditEvent('admin_session_verified', 'Verified via Firestore Security Rules', '..');
  return result;
}

export async function signInWithEmailAndPassword(email, password) {
  return signInAdminWithEmailPassword(email, password, '..');
}

export async function sendVerificationEmailForCurrentUser() {
  return sendCurrentUserVerificationEmail('..');
}

export async function reloadCurrentAdminUser() {
  return reloadCurrentUser('..');
}

export async function requestPasswordReset(email) {
  await sendAdminPasswordReset(email, '..');
  return {
    ok: true,
    message:
      'If an administrator account exists for that email address, Firebase has sent a password reset link.',
  };
}

export async function changeAdminPassword(currentPassword, newPassword) {
  await changeSignedInAdminPassword(currentPassword, newPassword, '..');
  await recordFirestoreAuditEvent('password_changed', 'Administrator updated Firebase Auth password', '..');
  return { ok: true };
}

export async function logoutAdmin() {
  try {
    await signOutAdmin('..');
  } catch {
    // Proceed cleanly even if Firebase state was already cleared
  }
}

export async function loadAdminWorkspace() {
  try {
    const firestoreData = await loadAdminFirestoreWorkspace('..');
    return {
      workspace: firestoreData,
      source: 'firestore',
      loadedCollections: firestoreData?._loadedCollections || {
        site_public: true,
        projects: true,
        memories: true,
        journal: true,
      },
    };
  } catch (err) {
    if (String(err?.code || '') === 'permission-denied') {
      const denied = new Error('Administrator authorization required to load workspace.');
      denied.status = 403;
      throw denied;
    }
    throw err;
  }
}

export async function saveAdminSiteDoc(docKey, _localFileName, payload) {
  if (!docKey) return;
  await saveFirestoreSiteDoc(docKey, payload, '..');
  await recordFirestoreAuditEvent('site_doc_saved', `Updated site_public/${docKey}`, '..');
}

export async function saveAdminCollectionEntry(collectionName, entry) {
  if (!collectionName || !entry) return;
  await saveFirestoreCollectionDoc(collectionName, entry, '..');
  await recordFirestoreAuditEvent('entry_saved', `Saved ${collectionName}/${entry.id || ''}`, '..');
}

export async function deleteAdminCollectionEntry(collectionName, docId) {
  if (!collectionName || !docId) return;
  await deleteFirestoreCollectionDoc(collectionName, docId, '..');
  await recordFirestoreAuditEvent('entry_deleted', `Deleted ${collectionName}/${docId}`, '..');
}

export async function syncLocalPublicJson(file, data) {
  if (file === 'memories.json' && Array.isArray(data?.categories)) {
    await saveFirestoreSiteDoc('memoriesMeta', { categories: data.categories }, '..');
    await recordFirestoreAuditEvent('categories_saved', 'Updated memories categories in Firestore', '..');
  } else if (file === 'journal.json' && Array.isArray(data?.categories)) {
    await saveFirestoreSiteDoc('journalMeta', { categories: data.categories }, '..');
    await recordFirestoreAuditEvent('categories_saved', 'Updated journal categories in Firestore', '..');
  }
  return { ok: true, mode: 'firebase-firestore' };
}

export async function fetchSecurityOverview() {
  const { auth } = await getFirebaseContext('..');
  const user = auth.currentUser;
  const events = await loadFirestoreAuditEvents(25, '..').catch(() => []);
  return {
    authMethod: 'Firebase Authentication (Email + Password) & Firestore Security Rules',
    allowlistMode: 'UID-Based Firestore Rules (Verified Email/Password)',
    adminEmail: user?.email || '',
    adminUid: user?.uid || '',
    storageMode: 'Firebase Firestore Primary (Spark Plan Compatible)',
    backupWorkflow: 'Manual Public JSON / ZIP Export → GitHub data/',
    events,
  };
}

export async function logAdminAuditEvent(type, detail) {
  await recordFirestoreAuditEvent(type, detail, '..');
}

export function downloadTextFile(filename, text, mimeType = 'application/json') {
  const blob = new Blob([text], { type: mimeType });
  downloadBlobFile(filename, blob);
}

export function downloadBlobFile(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
