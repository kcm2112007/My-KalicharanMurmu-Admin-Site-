import { getSavedTheme, saveTheme } from './storage.js';

export function initTheme(defaultTheme = 'dark') {
  const saved = getSavedTheme();
  const initial = saved || defaultTheme || 'dark';
  applyTheme(initial, false);

  const toggleBtn = document.getElementById('theme-toggle');
  const drawerBtn = document.getElementById('drawer-theme-toggle');

  const handleToggle = () => {
    const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
    applyTheme(next, true);
  };

  toggleBtn?.addEventListener('click', handleToggle);
  drawerBtn?.addEventListener('click', handleToggle);
}

export function applyTheme(theme, persist = true) {
  const isDark = theme !== 'light';
  document.documentElement.classList.toggle('dark', isDark);

  const label = document.getElementById('theme-toggle-label');
  const toggleBtn = document.getElementById('theme-toggle');
  if (label) {
    label.textContent = isDark ? 'Light Surface' : 'Cyberpunk Dark';
  }
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-pressed', String(isDark));
  }

  if (persist) {
    saveTheme(isDark ? 'dark' : 'light');
  }
}
