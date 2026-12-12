/**
 * Central Portfolio Configuration
 *
 * FORMSPREE CONFIGURATION:
 * Public Formspree endpoint URL preserved for direct contact form submissions.
 * Never place private Formspree API keys or tokens in frontend code.
 */
export const FORMSPREE_CONFIG = {
  endpoint: 'https://formspree.io/f/mvkodere',
  defaultSuccessMessage: "Thank you! Your message has been sent successfully. I'll get back to you soon.",
  defaultErrorMessage: 'Something went wrong. Please try again or contact me directly by email.',
};

/**
 * OPTION A ARCHITECTURE (ACTIVE):
 * Firebase Firestore is the single source of truth for live portfolio content on GitHub Pages
 * and Firebase Spark plan. No Cloud Functions, Node backend, or Firebase Blaze plan is required.
 *
 * LEGACY / DISCONNECTED OPTIONAL CONFIG:
 * Retained as empty for backward compatibility with optional unused `functions/` source code.
 * Normal CMS operations do not call Cloud Functions or require GitHub API tokens.
 */
export const CLOUD_FUNCTIONS_CONFIG = {
  adminApiUrl: '',
};

const FORMSPREE_ENDPOINT_REGEX = /^https:\/\/formspree\.io\/f\/[a-zA-Z0-9_-]{4,64}$/;

export function isValidFormspreeEndpoint(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.includes('YOUR_FORMSPREE_FORM_ID')) return false;
  return FORMSPREE_ENDPOINT_REGEX.test(trimmed);
}

export function resolveFormspreeEndpoint(settingsContact) {
  const fromSettings = settingsContact?.formspreeEndpoint?.trim() || '';
  if (isValidFormspreeEndpoint(fromSettings)) {
    return fromSettings;
  }
  const fromConfig = FORMSPREE_CONFIG.endpoint?.trim() || '';
  if (isValidFormspreeEndpoint(fromConfig)) {
    return fromConfig;
  }
  return '';
}

function isLocalBrowserHost() {
  if (typeof window === 'undefined') return false;
  const host = String(window.location?.hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function isValidAdminApiUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (
    !trimmed ||
    trimmed.includes('YOUR_') ||
    trimmed.includes('PROJECT_ID') ||
    trimmed.includes('<')
  ) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (isLoopback) {
    // Strictly reject localhost URLs unless running locally for Firebase Emulator testing
    return isLocalBrowserHost() && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  }

  return parsed.protocol === 'https:';
}

export function resolveAdminApiUrl(firebaseConfig = null) {
  const candidates = [
    CLOUD_FUNCTIONS_CONFIG.adminApiUrl,
    firebaseConfig?.adminApiUrl,
  ];
  for (const candidate of candidates) {
    if (isValidAdminApiUrl(candidate)) {
      return String(candidate).trim().replace(/\/+$/, '');
    }
  }
  return '';
}
