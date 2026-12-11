import { resolveAdminApiUrl } from '../assets/js/config.js';
import {
  changeSignedInAdminPassword,
  deleteFirestoreCollectionDoc,
  getFirebaseContext,
  getFreshAdminIdToken,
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

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 12000;

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

let resolvedBackendUrl = '';

export async function initializeAdminClient() {
  let firebaseReady = false;
  let firebaseConfig = null;
  let configError = '';

  try {
    const ctx = await getFirebaseContext('..');
    firebaseReady = true;
    firebaseConfig = ctx.config;
  } catch (err) {
    configError = err instanceof Error ? err.message : 'Could not initialize Firebase.';
  }

  resolvedBackendUrl = resolveAdminApiUrl(firebaseConfig);
  const cloudFunctionsConfigured = Boolean(resolvedBackendUrl);

  const missingItems = [];
  if (!firebaseReady) {
    missingItems.push(configError || 'Valid Firebase web config in firebase-applet-config.json');
  }

  return {
    firebaseReady,
    cloudFunctionsConfigured,
    adminApiUrl: resolvedBackendUrl,
    mode: cloudFunctionsConfigured ? 'cloud-functions+firestore' : 'firebase-firestore',
    missingItems,
  };
}

export function getResolvedAdminApiUrl() {
  return resolvedBackendUrl;
}

export function isCloudFunctionsEnabled() {
  return Boolean(resolvedBackendUrl);
}

export async function observeAdminAuthState(callback) {
  return subscribeAuthState(callback, '..');
}

async function apiRequest(endpointPath, options = {}, { retriedOn401 = false } = {}) {
  if (!resolvedBackendUrl) {
    const err = new Error('Optional Cloud Functions endpoint is not configured.');
    err.code = 'BACKEND_URL_MISSING';
    err.status = 503;
    throw err;
  }

  const token = await getFreshAdminIdToken(Boolean(options.forceTokenRefresh), '..');
  if (!token) {
    const err = new Error('Administrator sign-in required.');
    err.code = 'UNAUTHENTICATED';
    err.status = 401;
    throw err;
  }

  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('X-Requested-With', 'PortfolioAdmin');
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);

  let resp;
  try {
    resp = await fetch(`${resolvedBackendUrl}${endpointPath}`, {
      method: options.method || 'GET',
      body: options.body,
      headers,
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (networkErr) {
    window.clearTimeout(timeoutId);
    if (networkErr?.name === 'AbortError') {
      const timeoutErr = new Error(
        'Backend verification timed out after 12 seconds. Check your internet connection and retry.'
      );
      timeoutErr.isTimeout = true;
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    const fetchErr = new Error(
      'Unable to reach the Firebase Cloud Functions backend. Verify the HTTPS URL and ALLOWED_ORIGINS secret.'
    );
    fetchErr.isNetworkError = true;
    fetchErr.status = 503;
    throw fetchErr;
  } finally {
    window.clearTimeout(timeoutId);
  }

  if (resp.status === 401 && !retriedOn401) {
    return apiRequest(
      endpointPath,
      { ...options, forceTokenRefresh: true },
      { retriedOn401: true }
    );
  }

  let data = null;
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
  }

  if (!resp.ok) {
    const err = new Error(data?.error || `Backend verification failed (HTTP ${resp.status}).`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }

  return data;
}

export async function verifyCurrentAdminSession() {
  if (resolvedBackendUrl) {
    return apiRequest('/session', { method: 'GET', forceTokenRefresh: true });
  }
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
  const [firestoreData, cloudRes] = await Promise.all([
    loadAdminFirestoreWorkspace('..').catch((err) => {
      if (String(err?.code || '') === 'permission-denied') {
        const denied = new Error('Administrator authorization required to load workspace.');
        denied.status = 403;
        throw denied;
      }
      return null;
    }),
    resolvedBackendUrl
      ? apiRequest('/workspace', { method: 'GET' }).catch((err) => {
          if (err?.status === 401 || err?.status === 403) throw err;
          return null;
        })
      : Promise.resolve(null),
  ]);

  const merged = {
    ...(cloudRes?.workspace || {}),
    ...(firestoreData || {}),
  };

  return {
    workspace: Object.keys(merged).length > 0 ? merged : null,
    source: resolvedBackendUrl ? 'firestore+cloud-functions' : 'firestore',
  };
}

export async function saveAdminSiteDoc(docKey, localFileName, payload, syncDataOverride = null) {
  if (docKey) {
    await saveFirestoreSiteDoc(docKey, payload, '..');
    await recordFirestoreAuditEvent('site_doc_saved', `Updated ${docKey}`, '..');
  }
  if (resolvedBackendUrl && localFileName) {
    await apiRequest('/local-sync', {
      method: 'POST',
      body: JSON.stringify({ file: localFileName, data: syncDataOverride ?? payload }),
    });
  }
}

export async function saveAdminCollectionEntry(collectionName, entry, localSyncFile, localData) {
  if (collectionName && entry) {
    await saveFirestoreCollectionDoc(collectionName, entry, '..');
    await recordFirestoreAuditEvent('entry_saved', `Saved ${collectionName}/${entry.id || ''}`, '..');
  }
  if (resolvedBackendUrl && localSyncFile) {
    await apiRequest('/local-sync', {
      method: 'POST',
      body: JSON.stringify({ file: localSyncFile, data: localData }),
    });
  }
}

export async function deleteAdminCollectionEntry(collectionName, docId, localSyncFile, localData) {
  if (collectionName && docId) {
    await deleteFirestoreCollectionDoc(collectionName, docId, '..');
    await recordFirestoreAuditEvent('entry_deleted', `Deleted ${collectionName}/${docId}`, '..');
  }
  if (resolvedBackendUrl && localSyncFile) {
    await apiRequest('/local-sync', {
      method: 'POST',
      body: JSON.stringify({ file: localSyncFile, data: localData }),
    });
  }
}

export async function syncLocalPublicJson(file, data) {
  if (file === 'memories.json' && Array.isArray(data?.categories)) {
    await saveFirestoreSiteDoc('memoriesMeta', { categories: data.categories }, '..');
  } else if (file === 'journal.json' && Array.isArray(data?.categories)) {
    await saveFirestoreSiteDoc('journalMeta', { categories: data.categories }, '..');
  }

  if (resolvedBackendUrl) {
    return apiRequest('/local-sync', {
      method: 'POST',
      body: JSON.stringify({ file, data }),
    });
  }
  return { ok: true, mode: 'firebase-firestore' };
}

export async function fetchSecurityOverview() {
  if (resolvedBackendUrl) {
    return apiRequest('/security', { method: 'GET' });
  }

  const { auth } = await getFirebaseContext('..');
  const user = auth.currentUser;
  const events = await loadFirestoreAuditEvents(25, '..').catch(() => []);
  return {
    authMethod: 'Firebase Authentication (Email + Password) & Firestore Security Rules',
    allowlistMode: 'Server-Enforced Firestore Rules (Verified Owner / Admin Registry)',
    adminEmail: user?.email || '',
    adminUid: user?.uid || '',
    githubConfigured: false,
    githubRepo: 'Live Firestore Sync (Optional Cloud Functions GitHub Sync Not Configured)',
    githubBranch: 'Firestore Live',
    events,
  };
}

export async function uploadAdminImage(folder, file, prefix = 'img') {
  if (!resolvedBackendUrl) {
    throw new Error(
      'Direct file upload to GitHub requires optional Cloud Functions deployment. Paste an HTTPS image URL or existing ./assets/images/... path in the image field instead.'
    );
  }

  const optimized = await optimizeImageForUpload(file);
  const filename = buildSuggestedImageFilename(prefix, optimized.ext);
  const base64 = await blobToBase64(optimized.blob);

  const res = await apiRequest('/upload', {
    method: 'POST',
    timeoutMs: 25000,
    body: JSON.stringify({
      folder,
      filename,
      base64,
    }),
  });

  return {
    path: res.path,
    filename,
    optimized,
  };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read image bytes.'));
    reader.readAsDataURL(blob);
  });
}

async function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function loadDrawableImage(file) {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    return {
      width: bmp.width,
      height: bmp.height,
      draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
      release: () => bmp.close?.(),
    };
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        release: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file.'));
    };
    img.src = url;
  });
}

export async function optimizeImageForUpload(
  file,
  { maxDimension = 1920, targetMaxBytes = 2.1 * 1024 * 1024 } = {}
) {
  if (!file || !ALLOWED_IMAGE_MIMES.has(file.type)) {
    throw new Error('Unsupported format. Please select a JPG, PNG, or WebP image.');
  }

  const originalSize = Number(file.size || 0);
  if (originalSize === 0) {
    throw new Error('Selected image file is empty.');
  }

  const canUseCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
  if (!canUseCanvas || originalSize <= 750 * 1024) {
    return {
      blob: file,
      mimeType: file.type,
      ext: MIME_TO_EXT[file.type],
      originalSize,
      finalSize: originalSize,
      optimized: false,
    };
  }

  let drawable;
  try {
    drawable = await loadDrawableImage(file);
  } catch {
    return {
      blob: file,
      mimeType: file.type,
      ext: MIME_TO_EXT[file.type],
      originalSize,
      finalSize: originalSize,
      optimized: false,
    };
  }

  try {
    const scale = Math.min(1, maxDimension / Math.max(drawable.width, drawable.height));
    const width = Math.max(1, Math.round(drawable.width * scale));
    const height = Math.max(1, Math.round(drawable.height * scale));

    if (scale === 1 && originalSize <= targetMaxBytes) {
      return {
        blob: file,
        mimeType: file.type,
        ext: MIME_TO_EXT[file.type],
        originalSize,
        finalSize: originalSize,
        optimized: false,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas compression unavailable.');
    }
    drawable.draw(ctx, width, height);

    const outputMime = file.type === 'image/png' ? 'image/webp' : file.type;
    for (const quality of [0.85, 0.75, 0.65, 0.55]) {
      const candidate = await canvasToBlob(canvas, outputMime, quality);
      if (candidate && candidate.size > 0 && candidate.size <= targetMaxBytes && ALLOWED_IMAGE_MIMES.has(candidate.type)) {
        return {
          blob: candidate,
          mimeType: candidate.type,
          ext: MIME_TO_EXT[candidate.type],
          originalSize,
          finalSize: candidate.size,
          optimized: true,
        };
      }
    }

    const jpegFallback = await canvasToBlob(canvas, 'image/jpeg', 0.72);
    if (jpegFallback && jpegFallback.size > 0 && jpegFallback.size <= MAX_UPLOAD_BYTES) {
      return {
        blob: jpegFallback,
        mimeType: 'image/jpeg',
        ext: 'jpg',
        originalSize,
        finalSize: jpegFallback.size,
        optimized: true,
      };
    }

    return {
      blob: file,
      mimeType: file.type,
      ext: MIME_TO_EXT[file.type],
      originalSize,
      finalSize: originalSize,
      optimized: false,
    };
  } finally {
    drawable.release?.();
  }
}

export function buildSuggestedImageFilename(prefix = 'image', ext = 'jpg') {
  const safePrefix = String(prefix || 'image').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'image';
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${safePrefix}-${Date.now()}-${suffix}.${ext}`;
}

export function downloadTextFile(filename, text, mimeType = 'application/json') {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
