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
