import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import {
  createRecaptchaVerifier,
  getFirebaseContext,
  handleFirestoreError,
  OperationType,
  sendPhoneOtpCode,
  signInWithGooglePopup,
  signOutFirebase,
} from '../assets/js/firebaseClient.js';

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;

// SHA-256 digest of the authorized E.164 admin phone number (avoids exposing raw number in client bundle;
// authoritative verification is strictly enforced in Firestore Security Rules and server.ts).
const AUTHORIZED_PHONE_SHA256 = '87219c2348efa2b666ec39298cc632a6598b6ef9c5ca2a12a1d459b4d4b9bf05';

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

let csrfTokenMemory = '';
let activeRecaptchaVerifier = null;

export function setCsrfToken(token) {
  csrfTokenMemory = String(token || '');
}

export function getCsrfToken() {
  return csrfTokenMemory;
}

export function normalizeAdminPhoneNumber(rawInput) {
  const stripped = String(rawInput || '').trim().replace(/[\s()-]/g, '');
  if (!stripped) {
    throw new Error('Please enter your mobile number.');
  }

  let normalized = stripped;
  if (/^[6-9]\d{9}$/.test(stripped)) {
    normalized = `+91${stripped}`;
  } else if (/^91[6-9]\d{9}$/.test(stripped)) {
    normalized = `+${stripped}`;
  } else if (/^0[6-9]\d{9}$/.test(stripped)) {
    normalized = `+91${stripped.slice(1)}`;
  }

  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new Error('Enter a valid mobile number with country code (for example +91 XXXXXXXXXX).');
  }
  return normalized;
}

export function maskPhoneNumber(e164) {
  const str = String(e164 || '');
  if (str.length < 7) return str;
  return `${str.slice(0, 3)} ${'•'.repeat(Math.max(4, str.length - 7))}${str.slice(-4)}`;
}

async function sha256Hex(value) {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return null;
  }
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function assertAuthorizedAdminPhonePrecheck(e164Phone) {
  const digest = await sha256Hex(e164Phone);
  if (digest && digest !== AUTHORIZED_PHONE_SHA256) {
    throw new Error('Access denied. This mobile number is not authorized for administrator OTP login.');
  }
}

export function clearRecaptchaWidget() {
  if (activeRecaptchaVerifier) {
    try {
      activeRecaptchaVerifier.clear();
    } catch {
      // Ignore if already cleared
    }
    activeRecaptchaVerifier = null;
  }
  if (typeof document !== 'undefined') {
    const container = document.getElementById('recaptcha-container');
    if (container) {
      container.replaceChildren();
    }
  }
}

export function formatFirebaseAuthError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';

  if (code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain')) {
    return `Domain "${host}" is not authorized in Firebase Authentication. Add "${host}" in Firebase Console -> Authentication -> Settings -> Authorized domains, then retry.`;
  }
  if (code === 'auth/operation-not-allowed' || msg.includes('auth/operation-not-allowed')) {
    return 'Phone OTP sign-in is not enabled yet in Firebase Console. Open Authentication -> Sign-in method -> Phone -> Enable, then retry.';
  }
  if (code === 'auth/billing-not-enabled' || msg.includes('auth/billing-not-enabled')) {
    return 'Live SMS OTP in Firebase requires the Blaze billing plan, OR you can add your authorized mobile number under Firebase Console -> Authentication -> Sign-in method -> Phone -> Phone numbers for testing for free OTP testing.';
  }
  if (code === 'auth/captcha-check-failed' || msg.includes('auth/captcha-check-failed')) {
    return `reCAPTCHA verification failed for "${host}". Confirm this domain is listed in Firebase Authorized domains and retry.`;
  }
  if (code === 'auth/invalid-phone-number' || msg.includes('auth/invalid-phone-number')) {
    return 'Invalid mobile number format. Include your country code (e.g. +91 XXXXXXXXXX).';
  }
  if (code === 'auth/invalid-verification-code' || msg.includes('auth/invalid-verification-code')) {
    return 'Incorrect 6-digit OTP code. Check the SMS code and try again.';
  }
  if (code === 'auth/code-expired' || msg.includes('auth/code-expired')) {
    return 'This OTP code has expired. Click Resend OTP to request a new code.';
  }
  if (code === 'auth/too-many-requests' || code === 'auth/quota-exceeded' || msg.includes('too-many-requests')) {
    return 'Too many OTP attempts. Please wait a few minutes before requesting another SMS code.';
  }
  if (code === 'auth/popup-blocked' || msg.includes('auth/popup-blocked')) {
    return 'Google sign-in popup was blocked by Chrome. Allow popups for this site and click Continue with Google again.';
  }
  if (code === 'auth/popup-closed-by-user' || msg.includes('auth/popup-closed-by-user')) {
    return 'Google sign-in popup was closed before completing login.';
  }
  return msg || 'Authentication failed.';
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
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
  }

  if (!resp.ok) {
    const err = new Error(data?.error || `Request failed (${resp.status}).`);
    err.status = resp.status;
    err.data = data;
    err.staticUnavailable = !data && (resp.status === 404 || resp.status === 405);
    throw err;
  }

  return data;
}

export async function verifyStaticFirestoreAdminAccess(user) {
  const hasVerifiedEmail = Boolean(user?.email && user?.emailVerified);
  const hasVerifiedPhone = Boolean(user?.phoneNumber);
  if (!user || (!hasVerifiedEmail && !hasVerifiedPhone)) {
    throw new Error('Verified Google account or Mobile OTP sign-in is required.');
  }
  const { db } = await getFirebaseContext('..');
  try {
    // admin_private/{docKey} requires isAdmin() in firestore.rules even when absent
    await getDoc(doc(db, 'admin_private', 'workspace'));
    return true;
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('permission') || err?.code === 'permission-denied') {
      throw new Error('Access denied. This account is not authorized as administrator in Firestore rules.');
    }
    throw err;
  }
}

async function exchangeTokenForAdminSession(user) {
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
    return { user, sessionRes, staticMode: false };
  } catch (err) {
    if (err?.staticUnavailable) {
      try {
        await verifyStaticFirestoreAdminAccess(user);
        return {
          user,
          staticMode: true,
          sessionRes: {
            authenticated: true,
            staticMode: true,
            session: {
              uid: user.uid,
              email: user.email || '',
              phoneNumber: user.phoneNumber || '',
            },
          },
        };
      } catch (staticErr) {
        await signOutFirebase('..').catch(() => {});
        setCsrfToken('');
        throw staticErr;
      }
    }
    await signOutFirebase('..').catch(() => {});
    setCsrfToken('');
    throw err;
  }
}

export async function checkServerSession() {
  try {
    const res = await apiRequest('/api/admin/session', { method: 'GET' });
    if (res?.csrfToken) setCsrfToken(res.csrfToken);
    return res;
  } catch (err) {
    setCsrfToken('');
    return {
      authenticated: false,
      staticMode: Boolean(err?.staticUnavailable),
    };
  }
}

export async function sendAdminPhoneOtp(rawPhone, recaptchaContainerId = 'recaptcha-container') {
  const e164Phone = normalizeAdminPhoneNumber(rawPhone);
  await assertAuthorizedAdminPhonePrecheck(e164Phone);

  clearRecaptchaWidget();
  try {
    activeRecaptchaVerifier = await createRecaptchaVerifier(
      recaptchaContainerId,
      { size: 'invisible' },
      '..'
    );
    const confirmationResult = await sendPhoneOtpCode(e164Phone, activeRecaptchaVerifier, '..');
    return {
      confirmationResult,
      e164Phone,
      maskedPhone: maskPhoneNumber(e164Phone),
    };
  } catch (authErr) {
    clearRecaptchaWidget();
    throw new Error(formatFirebaseAuthError(authErr));
  }
}

export async function confirmAdminPhoneOtp(confirmationResult, otpCode) {
  if (!confirmationResult) {
    throw new Error('Request an OTP verification code first.');
  }
  const cleanCode = String(otpCode || '').trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('Enter the valid 6-digit numeric OTP code.');
  }

  let credential;
  try {
    credential = await confirmationResult.confirm(cleanCode);
  } catch (authErr) {
    throw new Error(formatFirebaseAuthError(authErr));
  } finally {
    clearRecaptchaWidget();
  }

  const user = credential?.user;
  if (!user) {
    throw new Error('OTP verification did not return an authenticated user.');
  }

  return exchangeTokenForAdminSession(user);
}

export async function signInAdminWithGoogle() {
  let credential;
  try {
    credential = await signInWithGooglePopup('..');
  } catch (authErr) {
    throw new Error(formatFirebaseAuthError(authErr));
  }

  const user = credential?.user;
  if (!user) {
    throw new Error('Google sign-in did not return a user account.');
  }

  return exchangeTokenForAdminSession(user);
}

export async function logoutAdmin() {
  clearRecaptchaWidget();
  try {
    await apiRequest('/api/admin/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  } catch {
    // Proceed with Firebase signOut even if backend session already expired or static hosting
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
 * hardened Firestore Security Rules when hosted statically (e.g. GitHub Pages).
 */
export async function saveAdminDocument(collection, docId, data, { isCreate = false } = {}) {
  const { auth, db } = await getFirebaseContext('..');
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Administrator sign-in expired. Please sign in again.');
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
    if (apiErr?.staticUnavailable || apiErr?.status === 404 || apiErr?.status === 405) {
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
    if (apiErr?.staticUnavailable || apiErr?.status === 404 || apiErr?.status === 405) {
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
    if (err?.staticUnavailable || err?.status === 404 || err?.status === 405) {
      return { ok: false, staticMode: true };
    }
    throw err;
  }
}

export async function uploadAdminImage(folder, file, prefix = 'img') {
  const optimized = await optimizeImageForUpload(file);
  const filename = buildSuggestedImageFilename(prefix, optimized.ext);
  const base64 = await blobToBase64(optimized.blob);

  try {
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
  } catch (err) {
    if (err?.staticUnavailable || err?.status === 404 || err?.status === 405) {
      throw new Error('Direct file upload requires the Node server or Cloud Functions; on static GitHub Pages, commit the image under assets/images/ and enter its path.');
    }
    throw err;
  }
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
