import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import { createGitHubContentClient } from './githubClient.js';
import { createAdminApiHandler } from './handler.js';

const GITHUB_TOKEN = defineSecret('GITHUB_TOKEN');
const GITHUB_OWNER = defineSecret('GITHUB_OWNER');
const GITHUB_REPO = defineSecret('GITHUB_REPO');
const GITHUB_BRANCH = defineSecret('GITHUB_BRANCH');
const ADMIN_UID = defineSecret('ADMIN_UID');
const ALLOWED_ORIGINS = defineSecret('ALLOWED_ORIGINS');

function getFirebaseAdminApp() {
  if (getApps().length) return getApp();
  const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'gen-lang-client-0115010363';
  return initializeApp({ projectId });
}

function getOptionalFirestore() {
  const adminApp = getFirebaseAdminApp();
  const databaseId = String(
    process.env.FIRESTORE_DATABASE_ID ||
      'ai-studio-personalportfoli-6ee31e39-4b4f-49cd-b8d3-cd5c37196889'
  ).trim();
  return databaseId ? getFirestore(adminApp, databaseId) : getFirestore(adminApp);
}

const firestoreStore = {
  async readWorkspace() {
    const db = getOptionalFirestore();
    const snap = await db.collection('admin_private').doc('workspace').get();
    if (!snap.exists) return {};
    const data = snap.data();
    return data?.payload && typeof data.payload === 'object' ? data.payload : {};
  },
  async saveWorkspaceSection(sectionKey, sectionValue, adminUid) {
    const db = getOptionalFirestore();
    const docRef = db.collection('admin_private').doc('workspace');
    await docRef.set(
      {
        docKey: 'workspace',
        updatedBy: adminUid,
        updatedAt: FieldValue.serverTimestamp(),
        [`payload.${sectionKey}`]: sectionValue,
      },
      { merge: true }
    );
  },
  async appendAuditEvent(entry) {
    const db = getOptionalFirestore();
    await db.collection('admin_audit').doc(entry.id).set({
      id: entry.id,
      action: entry.type,
      outcome: entry.outcome,
      detail: entry.detail,
      actorUid: entry.actorUid || 'anonymous',
      createdAt: FieldValue.serverTimestamp(),
      timestampIso: entry.timestamp,
    });
  },
  async listAuditEvents(limitCount = 25) {
    const db = getOptionalFirestore();
    const snap = await db
      .collection('admin_audit')
      .orderBy('createdAt', 'desc')
      .limit(limitCount)
      .get();
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: d.id || docSnap.id,
        timestamp: d.timestampIso || new Date().toISOString(),
        type: d.action || 'event',
        outcome: d.outcome || 'allowed',
        detail: d.detail || '',
      };
    });
  },
};

function readRuntimeConfig() {
  return {
    projectId: process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'gen-lang-client-0115010363',
    adminUid: ADMIN_UID.value() || process.env.ADMIN_UID || '',
    adminEmail: process.env.ADMIN_EMAIL || '',
    allowedOrigins: ALLOWED_ORIGINS.value() || process.env.ALLOWED_ORIGINS || '',
    githubToken: GITHUB_TOKEN.value() || process.env.GITHUB_TOKEN || '',
    githubOwner: GITHUB_OWNER.value() || process.env.GITHUB_OWNER || '',
    githubRepo: GITHUB_REPO.value() || process.env.GITHUB_REPO || '',
    githubBranch: GITHUB_BRANCH.value() || process.env.GITHUB_BRANCH || 'main',
  };
}

const githubClient = createGitHubContentClient(() => {
  const cfg = readRuntimeConfig();
  return {
    token: cfg.githubToken,
    owner: cfg.githubOwner,
    repo: cfg.githubRepo,
    branch: cfg.githubBranch,
  };
});

const app = createAdminApiHandler({
  verifyIdToken: async (idToken) => {
    const auth = getAuth(getFirebaseAdminApp());
    // Uses 1-arg verifyIdToken(idToken) for broad IAM compatibility across Firebase tiers
    return auth.verifyIdToken(idToken);
  },
  getConfig: readRuntimeConfig,
  githubClient,
  firestoreStore,
});

export const adminApi = onRequest(
  {
    region: 'us-central1',
    timeoutSeconds: 30,
    memory: '256MiB',
    secrets: [
      GITHUB_TOKEN,
      GITHUB_OWNER,
      GITHUB_REPO,
      GITHUB_BRANCH,
      ADMIN_UID,
      ALLOWED_ORIGINS,
    ],
  },
  app
);
