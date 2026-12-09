import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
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
    const db = cfg.firestoreDatabaseId
      ? getFirestore(app, cfg.firestoreDatabaseId)
      : getFirestore(app);

    if (typeof window !== 'undefined') {
      testConnection(db);
    }

    return { app, db, config: cfg };
  })().catch((err) => {
    cachedContextPromise = null;
    throw err;
  });

  return cachedContextPromise;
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
