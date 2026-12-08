export const STORAGE_KEYS = {
  THEME: 'portfolio_theme',
};

export function getSavedTheme() {
  try {
    return localStorage.getItem(STORAGE_KEYS.THEME);
  } catch {
    return null;
  }
}

export function saveTheme(theme) {
  try {
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}
