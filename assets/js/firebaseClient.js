import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  EmailAuthProvider,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  collection,
  query,
  where,
  limit,
  getDocs,
  getDocFromServer,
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

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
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
      return 'Too many failed attempts. Wait a few minutes before trying again.';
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

async function testConnection(db) {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[firebaseClient] Please check your Firebase configuration.');
    }
  }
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
    const db = cfg.firestoreDatabaseId
      ? getFirestore(app, cfg.firestoreDatabaseId)
      : getFirestore(app);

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

export async function sendAdminPasswordReset(email, rootPrefix = '.') {
  const { auth } = await getFirebaseContext(rootPrefix);
  try {
    await sendPasswordResetEmail(auth, String(email || '').trim());
  } catch (err) {
    const code = String(err?.code || '');
    // Prevent user enumeration for missing email addresses while surfacing configuration errors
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
 * Loads publicly published portfolio data from Firestore using bounded queries
 * that strictly match security rule public boundaries.
 */
export async function loadPublicFirestoreBundle(rootPrefix = '.') {
  try {
    const { db } = await getFirebaseContext(rootPrefix);

    const [siteSnap, projectsSnap, memoriesSnap, journalSnap] = await Promise.all([
      getDocs(query(collection(db, 'site_public'), limit(20))).catch(() => null),
      getDocs(query(collection(db, 'projects'), where('published', '==', true), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'memories'), where('status', '==', 'published'), limit(100))).catch(() => null),
      getDocs(query(collection(db, 'journal'), where('status', '==', 'published'), limit(100))).catch(() => null),
    ]);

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

    return {
      connected: true,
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
