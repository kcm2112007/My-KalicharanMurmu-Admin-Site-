import { resolveAdminApiUrl } from '../assets/js/config.js';
import {
  changeSignedInAdminPassword,
  getFirebaseContext,
  getFreshAdminIdToken,
  sendAdminPasswordReset,
  signInAdminWithEmailPassword,
  signOutAdmin,
  subscribeAuthState,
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
  const backendConfigured = Boolean(resolvedBackendUrl);

  const missingItems = [];
  if (!firebaseReady) {
    missingItems.push(configError || 'Valid Firebase web config in firebase-applet-config.json');
  }
  if (!backendConfigured) {
    missingItems.push(
      'Deployed HTTPS Firebase Cloud Functions URL in assets/js/config.js (CLOUD_FUNCTIONS_CONFIG.adminApiUrl)'
    );
  }

  return {
    firebaseReady,
    backendConfigured,
    adminApiUrl: resolvedBackendUrl,
    missingItems,
  };
}

export function getResolvedAdminApiUrl() {
  return resolvedBackendUrl;
}

export async function observeAdminAuthState(callback) {
  return subscribeAuthState(callback, '..');
}

async function apiRequest(endpointPath, options = {}, { retriedOn401 = false } = {}) {
  if (!resolvedBackendUrl) {
    const err = new Error(
      'Firebase Cloud Functions endpoint is not configured yet. Deploy functions/ and set CLOUD_FUNCTIONS_CONFIG.adminApiUrl in assets/js/config.js.'
    );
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
        'Backend verification timed out after 12 seconds. Check that your Cloud Function is deployed and reachable.'
      );
      timeoutErr.isTimeout = true;
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    const fetchErr = new Error(
      'Unable to reach the Firebase Cloud Functions backend. Verify the deployed HTTPS URL and ALLOWED_ORIGINS CORS secret.'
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
  return apiRequest('/session', { method: 'GET', forceTokenRefresh: true });
}

export async function signInWithEmailAndPassword(email, password) {
  return signInAdminWithEmailPassword(email, password, '..');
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
  return apiRequest('/workspace', { method: 'GET' });
}

export async function syncLocalPublicJson(file, data) {
  return apiRequest('/local-sync', {
    method: 'POST',
    body: JSON.stringify({ file, data }),
  });
}

export async function fetchSecurityOverview() {
  return apiRequest('/security', { method: 'GET' });
}

export async function uploadAdminImage(folder, file, prefix = 'img') {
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
