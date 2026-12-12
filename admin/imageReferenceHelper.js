/**
 * Option A Image Reference Validator & Preview Helper
 *
 * Supports:
 * - Method A: Strictly HTTPS external image URLs (`https://...`)
 * - Method B: Repository-relative image paths (`./assets/images/...`, `/assets/images/...`, `assets/images/...`)
 *
 * Rejects non-HTTPS external URLs (`http://`, `javascript:`, `data:`), path traversal (`..`),
 * and invalid syntax before saving to Firestore.
 */

const REPO_IMAGE_PATH_REGEX =
  /^(?:\.\/|\/)?assets\/images\/[a-zA-Z0-9._\-/]+\.(jpg|jpeg|png|webp|gif|svg|avif)$/i;

function resolvePreviewUrl(url, rootPrefix = '..') {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('./')) {
    return `${rootPrefix}/${trimmed.slice(2)}`;
  }
  if (trimmed.startsWith('/')) {
    return `${rootPrefix}/${trimmed.slice(1)}`;
  }
  return `${rootPrefix}/${trimmed}`;
}

export function validateImageReference(rawInput, { allowEmpty = false } = {}) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    if (allowEmpty) {
      return { valid: true, normalized: '', kind: 'empty', error: '' };
    }
    return {
      valid: false,
      normalized: '',
      kind: 'invalid',
      error: 'Enter an HTTPS image URL (https://...) or a repository image path (./assets/images/...).',
    };
  }

  if (trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed)) {
    return {
      valid: false,
      normalized: '',
      kind: 'invalid',
      error: 'Image path cannot contain spaces, backslashes, or ".." path traversal.',
    };
  }

  // Method B: Repository-relative image path
  if (
    trimmed.startsWith('./assets/images/') ||
    trimmed.startsWith('/assets/images/') ||
    trimmed.startsWith('assets/images/')
  ) {
    if (!REPO_IMAGE_PATH_REGEX.test(trimmed)) {
      return {
        valid: false,
        normalized: '',
        kind: 'invalid',
        error:
          'Repository path must point to an image inside ./assets/images/ (ending in .jpg, .png, .webp, .gif, .svg, or .avif).',
      };
    }
    const stripped = trimmed.replace(/^(\.\/|\/)/, '');
    return {
      valid: true,
      normalized: `./${stripped}`,
      kind: 'repo-path',
      error: '',
    };
  }

  // Method A: Strictly HTTPS URL
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalized: '',
      kind: 'invalid',
      error:
        'Invalid image reference. Use a full https:// URL or a repository path starting with ./assets/images/.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalized: '',
      kind: 'invalid',
      error: 'External image URLs must use HTTPS (https://...). Non-HTTPS links are rejected.',
    };
  }

  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    return {
      valid: false,
      normalized: '',
      kind: 'invalid',
      error: 'HTTPS image URL must include a valid public domain name.',
    };
  }

  return {
    valid: true,
    normalized: parsed.href,
    kind: 'https-url',
    error: '',
  };
}

/**
 * Verifies that an image URL or repository path actually loads in the browser.
 * Resolves cleanly without mutating the saved field if loading fails.
 */
export function probeImageLoadable(rawInput, { rootPrefix = '..', timeoutMs = 8000 } = {}) {
  const check = validateImageReference(rawInput, { allowEmpty: false });
  if (!check.valid) {
    return Promise.resolve({ ok: false, ...check });
  }

  const resolvedSrc = resolvePreviewUrl(check.normalized, rootPrefix);
  if (typeof Image === 'undefined') {
    return Promise.resolve({ ok: true, ...check, resolvedSrc });
  }

  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (ok, error = '') => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve({
        ok,
        ...check,
        resolvedSrc,
        width: ok ? img.naturalWidth : 0,
        height: ok ? img.naturalHeight : 0,
        error,
      });
    };

    const timer = window.setTimeout(() => {
      finish(
        false,
        check.kind === 'repo-path'
          ? 'Timed out loading repository image. Confirm the file is committed in your GitHub repository and published on GitHub Pages.'
          : 'Timed out loading external HTTPS image. Verify the URL is publicly accessible.'
      );
    }, timeoutMs);

    img.referrerPolicy = 'no-referrer';
    img.onload = () => finish(true);
    img.onerror = () =>
      finish(
        false,
        check.kind === 'repo-path'
          ? `Could not load "${check.normalized}". Confirm the file exists in your repository and GitHub Pages has finished publishing.`
          : 'Could not load image from this HTTPS URL. Check that it links directly to a public image file.'
      );
    img.src = resolvedSrc;
  });
}
