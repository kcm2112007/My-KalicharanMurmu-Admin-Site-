import { loadJournalData, loadPortfolioData } from './dataService.js';
import { initTheme } from './theme.js';
import {
  extractJournalCategories,
  getPublishedJournalEntries,
  sortJournalChronologically,
} from './journalService.js';
import { buildJournalCard } from './renderer.js';
import { setupDetailModal } from './app.js';

function setupMobileDrawer() {
  const toggleBtn = document.getElementById('mobile-menu-toggle');
  const closeBtn = document.getElementById('mobile-menu-close');
  const drawer = document.getElementById('mobile-drawer');
  const backdrop = document.getElementById('mobile-drawer-backdrop');

  if (!toggleBtn || !drawer) return;

  const openDrawer = () => {
    drawer.hidden = false;
    toggleBtn.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
  };

  const closeDrawer = () => {
    drawer.hidden = true;
    toggleBtn.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  };

  toggleBtn.addEventListener('click', openDrawer);
  closeBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);

  drawer.querySelectorAll('a').forEach((link) => link.addEventListener('click', closeDrawer));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !drawer.hidden) closeDrawer();
  });
}

async function initJournalPage() {
  setupMobileDrawer();
  const { openJournalEntry } = setupDetailModal('..');

  const [{ profile, settings }, journalData] = await Promise.all([
    loadPortfolioData('../data'),
    loadJournalData('../data'),
  ]);

  initTheme(settings.defaultTheme || 'dark');

  const displayName = profile.name && !profile.name.startsWith('[') ? profile.name : 'Portfolio';
  const navBrand = document.getElementById('nav-brand');
  const drawerBrand = document.getElementById('drawer-brand');
  const footerName = document.getElementById('footer-name');
  const footerYear = document.getElementById('footer-year');
  const footerNote = document.getElementById('footer-note');
  if (navBrand) navBrand.textContent = displayName;
  if (drawerBrand) drawerBrand.textContent = displayName;
  if (footerName) footerName.textContent = profile.name || '[YOUR NAME]';
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());
  if (footerNote) {
    const txt = (settings.footerText || '').trim();
    footerNote.textContent = txt;
    footerNote.hidden = !txt;
  }

  document.title = settings.siteTitle ? `Journal — ${settings.siteTitle}` : 'Journal';

  const published = sortJournalChronologically(getPublishedJournalEntries(journalData));
  const categories = extractJournalCategories(published, journalData.categories || []);

  const state = { category: 'All', query: '' };
  const catBar = document.getElementById('journal-category-bar');
  const searchInput = document.getElementById('journal-search');
  const countEl = document.getElementById('journal-count');
  const grid = document.getElementById('journal-archive-grid');
  const empty = document.getElementById('journal-empty');

  const renderTabs = () => {
    if (!catBar) return;
    catBar.replaceChildren();
    for (const cat of ['All', ...categories]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-tab${state.category === cat ? ' is-active' : ''}`;
      btn.textContent = cat;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(state.category === cat));
      btn.addEventListener('click', () => {
        state.category = cat;
        renderTabs();
        renderList();
      });
      catBar.appendChild(btn);
    }
  };

  const renderList = () => {
    if (!grid || !empty) return;
    const q = state.query.trim().toLowerCase();
    const filtered = published.filter((item) => {
      if (state.category !== 'All' && item.category !== state.category) return false;
      if (q) {
        const hay = `${item.title} ${item.excerpt} ${item.content} ${(item.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (countEl) {
      countEl.textContent = `${filtered.length} published ${filtered.length === 1 ? 'entry' : 'entries'}`;
    }

    grid.replaceChildren();
    if (filtered.length === 0) {
      grid.hidden = true;
      empty.hidden = false;
      return;
    }

    grid.hidden = false;
    empty.hidden = true;

    for (const entry of filtered) {
      grid.appendChild(
        buildJournalCard(entry, {
          rootPrefix: '..',
          onOpen: openJournalEntry,
        })
      );
    }
  };

  searchInput?.addEventListener('input', () => {
    state.query = searchInput.value;
    renderList();
  });

  renderTabs();
  renderList();
}

document.addEventListener('DOMContentLoaded', initJournalPage);
