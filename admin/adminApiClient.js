import {
  doc,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import {
  getFirebaseContext,
  handleFirestoreError,
  OperationType,
  signInWithGooglePopup,
  signOutFirebase,
} from '../assets/js/firebaseClient.js';

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

let csrfTokenMemory = '';

export function setCsrfToken(token) {
  csrfTokenMemory = String(token || '');
}

export function getCsrfToken() {
  return csrfTokenMemory;
}

async function apiRequest(url, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'PortfolioAdmin');
  if (csrfTokenMemory) {
    headers.set('X-CSRF-Token', csrfTokenMemory);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(url, {
    credentials: 'include',
    ...options,
    headers,
  });

  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }

  if (!resp.ok) {
    const err = new Error(data?.error || `Request failed (${resp.status}).`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }

  return data;
}

export async function checkServerSession() {
  try {
    const res = await apiRequest('/api/admin/session', { method: 'GET' });
    if (res?.csrfToken) setCsrfToken(res.csrfToken);
    return res;
  } catch {
    setCsrfToken('');
    return { authenticated: false };
  }
}

export async function signInAdminWithGoogle() {
  const credential = await signInWithGooglePopup('..');
  const user = credential?.user;
  if (!user) {
    throw new Error('Google sign-in did not return a user account.');
  }

  const idToken = await user.getIdToken(true);
  try {
    const sessionRes = await apiRequest('/api/admin/session', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({}),
    });
    if (sessionRes?.csrfToken) {
      setCsrfToken(sessionRes.csrfToken);
    }
    return { user, sessionRes };
  } catch (err) {
    // Reject unauthorized Google account immediately and sign out client auth state
    await signOutFirebase('..').catch(() => {});
    setCsrfToken('');
    throw err;
  }
}

export async function logoutAdmin() {
  try {
    await apiRequest('/api/admin/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  } catch {
    // Proceed with Firebase signOut even if backend session already expired
  } finally {
    setCsrfToken('');
    await signOutFirebase('..').catch(() => {});
  }
}

export async function fetchSecurityOverview() {
  return apiRequest('/api/admin/security', { method: 'GET' });
}

export async function revokeAdminSession(payload) {
  return apiRequest('/api/admin/sessions/revoke', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Persists a document through the server-verified admin endpoint (validating
 * HttpOnly session cookie + CSRF + fresh Firebase ID token), falling back to
 * hardened Firestore Security Rules ONLY if running purely static without an API.
 */
export async function saveAdminDocument(collection, docId, data, { isCreate = false } = {}) {
  const { auth, db } = await getFirebaseContext('..');
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Administrator sign-in expired. Please continue with Google again.');
  }

  const idToken = await user.getIdToken();
  try {
    return await apiRequest('/api/admin/firestore/write', {
      method: 'POST',
      headers: {
        'X-Firebase-Token': idToken,
      },
      body: JSON.stringify({ collection, docId, data, isCreate }),
    });
  } catch (apiErr) {
    if (apiErr?.status === 404) {
      // Static GitHub Pages fallback protected directly by firestore.rules
      try {
        const ref = doc(db, collection, docId);
        const payload = {
          ...data,
          updatedAt: serverTimestamp(),
          ...(isCreate ? { createdAt: serverTimestamp() } : {}),
        };
        await setDoc(ref, payload, { merge: !isCreate });
        return { ok: true, collection, docId };
      } catch (fsErr) {
        handleFirestoreError(fsErr, isCreate ? OperationType.CREATE : OperationType.UPDATE, `${collection}/${docId}`);
      }
    }
    throw apiErr;
  }
}

export async function deleteAdminDocument(collection, docId) {
  const { auth, db } = await getFirebaseContext('..');
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Administrator sign-in expired.');
  }

  const idToken = await user.getIdToken();
  try {
    return await apiRequest('/api/admin/firestore/delete', {
      method: 'POST',
      headers: {
        'X-Firebase-Token': idToken,
      },
      body: JSON.stringify({ collection, docId }),
    });
  } catch (apiErr) {
    if (apiErr?.status === 404) {
      try {
        await deleteDoc(doc(db, collection, docId));
        return { ok: true };
      } catch (fsErr) {
        handleFirestoreError(fsErr, OperationType.DELETE, `${collection}/${docId}`);
      }
    }
    throw apiErr;
  }
}

export async function syncLocalPublicJson(file, data) {
  try {
    return await apiRequest('/api/admin/local-sync', {
      method: 'POST',
      body: JSON.stringify({ file, data }),
    });
  } catch (err) {
    if (err?.status === 404) return { ok: false, staticMode: true };
    throw err;
  }
}

export async function uploadAdminImage(folder, file, prefix = 'img') {
  const optimized = await optimizeImageForUpload(file);
  const filename = buildSuggestedImageFilename(prefix, optimized.ext);
  const base64 = await blobToBase64(optimized.blob);

  const res = await apiRequest('/api/admin/upload', {
    method: 'POST',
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
