import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  RecaptchaVerifier,
  onAuthStateChanged,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  collection,
  query,
  where,
  limit,
  getDoc,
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
let activeAuthRef = null;

export function handleFirestoreError(error, operationType, path) {
  const user = activeAuthRef?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid || null,
      email: user?.email || null,
      emailVerified: user?.emailVerified ?? null,
      phoneNumber: user?.phoneNumber || null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId || null,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId || null,
          email: provider.email || null,
          phoneNumber: provider.phoneNumber || null,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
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
    if (!cfg?.projectId || String(cfg.projectId).includes('remixed-project-id')) {
      throw new Error('Firebase project configuration is not initialized.');
    }

    const app = getApps().length ? getApp() : initializeApp(cfg);
    const auth = getAuth(app);
    activeAuthRef = auth;
    const googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });

    // Always pass explicit firestoreDatabaseId per provisioned database
    const db = cfg.firestoreDatabaseId
      ? getFirestore(app, cfg.firestoreDatabaseId)
      : getFirestore(app);

    if (typeof window !== 'undefined') {
      testConnection(db);
    }

    return { app, auth, db, googleProvider, config: cfg };
  })().catch((err) => {
    cachedContextPromise = null;
    throw err;
  });

  return cachedContextPromise;
}

export async function signInWithGooglePopup(rootPrefix = '..') {
  const { auth, googleProvider } = await getFirebaseContext(rootPrefix);
  return signInWithPopup(auth, googleProvider);
}

export async function createRecaptchaVerifier(containerOrId, options = {}, rootPrefix = '..') {
  const { auth } = await getFirebaseContext(rootPrefix);
  return new RecaptchaVerifier(auth, containerOrId, {
    size: 'invisible',
    ...options,
  });
}

export async function sendPhoneOtpCode(phoneNumber, appVerifier, rootPrefix = '..') {
  const { auth } = await getFirebaseContext(rootPrefix);
  return signInWithPhoneNumber(auth, phoneNumber, appVerifier);
}

export async function signOutFirebase(rootPrefix = '..') {
  const { auth } = await getFirebaseContext(rootPrefix);
  return signOut(auth);
}

export async function subscribeAuthState(callback, rootPrefix = '..') {
  const { auth } = await getFirebaseContext(rootPrefix);
  return onAuthStateChanged(auth, (user) => callback(user));
}

/**
 * Loads publicly published portfolio data from Firestore using bounded queries
 * that strictly match security rule public boundaries.
 */
export async function loadPublicFirestoreBundle(rootPrefix = '.') {
  try {
    const { db } = await getFirebaseContext(rootPrefix);

    const [siteSnap, projectsSnap, memoriesSnap, journalSnap] = await Promise.all([
      getDocs(query(collection(db, 'site_public'), limit(20))).catch((err) => {
        if (String(err?.message || '').toLowerCase().includes('permission')) {
          handleFirestoreError(err, OperationType.LIST, 'site_public');
        }
        return null;
      }),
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

/**
 * Loads full admin collections (including unpublished drafts & audit trail)
 * ONLY after Google administrator authentication is verified.
 */
export async function loadAdminFirestoreBundle(rootPrefix = '..') {
  const { auth, db } = await getFirebaseContext(rootPrefix);
  if (!auth.currentUser) {
    throw new Error('Administrator authentication required.');
  }

  const [siteSnap, projectsSnap, memoriesSnap, journalSnap, auditSnap, privateDocSnap] = await Promise.all([
    getDocs(query(collection(db, 'site_public'), limit(20))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'site_public')
    ),
    getDocs(query(collection(db, 'projects'), limit(100))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'projects')
    ),
    getDocs(query(collection(db, 'memories'), limit(150))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'memories')
    ),
    getDocs(query(collection(db, 'journal'), limit(150))).catch((err) =>
      handleFirestoreError(err, OperationType.LIST, 'journal')
    ),
    getDocs(query(collection(db, 'admin_audit'), limit(50))).catch(() => null),
    getDoc(doc(db, 'admin_private', 'workspace')).catch(() => null),
  ]);

  const siteDocs = {};
  siteSnap.forEach((snapDoc) => {
    const data = snapDoc.data();
    if (data?.docKey && data?.payload) {
      siteDocs[data.docKey] = data.payload;
    }
  });

  return {
    siteDocs,
    projects: projectsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    memories: memoriesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    journal: journalSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    auditEvents: auditSnap ? auditSnap.docs.map((d) => ({ id: d.id, ...d.data() })) : [],
    privateWorkspace: privateDocSnap?.exists() ? privateDocSnap.data()?.payload || {} : {},
  };
}
