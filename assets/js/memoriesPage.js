import { loadMemoriesData, loadPortfolioData } from './dataService.js';
import { initTheme } from './theme.js';
import {
  getPublishedMemories,
  sortMemoriesChronologically,
  extractMemoryFacets,
  filterMemories,
  paginateMemories,
} from './memoriesService.js';
import { buildMemoryCard, initMemoryViewer } from './memoryViewer.js';

const PAGE_SIZE = 9;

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

async function initMemoriesPage() {
  setupMobileDrawer();
  const viewer = initMemoryViewer({ rootPrefix: '..' });

  const [{ profile, settings }, memoriesData] = await Promise.all([
    loadPortfolioData('../data'),
    loadMemoriesData('../data'),
  ]);

  initTheme(settings.defaultTheme || 'light');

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

  const vis = settings.sectionVisibility || {};
  document.querySelectorAll('[data-nav]').forEach((navLink) => {
    const key = navLink.getAttribute('data-nav');
    if (key && vis[key] === false) {
      navLink.hidden = true;
    }
  });

  const siteTitle = settings.siteTitle ? `My Memories — ${settings.siteTitle}` : 'My Memories';
  document.title = siteTitle;

  // Strictly published memories only
  const published = sortMemoriesChronologically(getPublishedMemories(memoriesData));
  const facets = extractMemoryFacets(published, memoriesData.categories);

  const filterState = {
    category: 'All',
    year: 'All',
    tag: 'All',
    query: '',
    page: 1,
  };

  const catBar = document.getElementById('memories-category-bar');
  const yearSelect = document.getElementById('memories-year-filter');
  const tagSelect = document.getElementById('memories-tag-filter');
  const searchInput = document.getElementById('memories-search');
  const resetBtn = document.getElementById('memories-reset-filters');
  const countEl = document.getElementById('memories-count');
  const grid = document.getElementById('memories-masonry-grid');
  const emptyState = document.getElementById('memories-empty');
  const emptyTitle = document.getElementById('memories-empty-title');
  const emptyCopy = document.getElementById('memories-empty-copy');
  const loadMoreWrap = document.getElementById('memories-load-more-wrap');
  const loadMoreBtn = document.getElementById('memories-load-more-btn');

  const populateSelect = (selectEl, items, allLabel) => {
    if (!selectEl) return;
    selectEl.replaceChildren();
    const allOpt = document.createElement('option');
    allOpt.value = 'All';
    allOpt.textContent = allLabel;
    selectEl.appendChild(allOpt);
    for (const val of items) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      selectEl.appendChild(opt);
    }
  };

  populateSelect(yearSelect, facets.years, 'All Years');
  populateSelect(tagSelect, facets.tags, 'All Tags');

  const renderCategoryTabs = () => {
    if (!catBar) return;
    catBar.replaceChildren();
    const cats = ['All', ...facets.categories];
    for (const cat of cats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-tab${filterState.category === cat ? ' is-active' : ''}`;
      btn.textContent = cat;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(filterState.category === cat));
      btn.addEventListener('click', () => {
        filterState.category = cat;
        filterState.page = 1;
        renderCategoryTabs();
        renderFeed();
      });
      catBar.appendChild(btn);
    }
  };

  const renderFeed = () => {
    if (!grid || !emptyState) return;
    const filtered = filterMemories(published, filterState);
    const { visibleItems, total, showing, hasMore } = paginateMemories(filtered, filterState.page, PAGE_SIZE);

    if (countEl) {
      countEl.textContent =
        published.length === 0
          ? '0 published memories'
          : `Showing ${showing} of ${total} ${total === 1 ? 'memory' : 'memories'}`;
    }

    grid.replaceChildren();
    const hasActiveFilter =
      filterState.category !== 'All' ||
      filterState.year !== 'All' ||
      filterState.tag !== 'All' ||
      Boolean(filterState.query.trim());

    if (resetBtn) resetBtn.hidden = !hasActiveFilter;

    if (visibleItems.length === 0) {
      grid.hidden = true;
      emptyState.hidden = false;
      if (loadMoreWrap) loadMoreWrap.hidden = true;
      if (published.length === 0) {
        if (emptyTitle) emptyTitle.textContent = 'No memories published yet';
        if (emptyCopy) {
          emptyCopy.textContent =
            'Published moments, travel logs, and photo stories added from the Admin Dashboard will appear here chronologically.';
        }
      } else {
        if (emptyTitle) emptyTitle.textContent = 'No matching memories found';
        if (emptyCopy) {
          emptyCopy.textContent = 'Try adjusting your search keywords, year, category, or tag filter.';
        }
      }
      return;
    }

    grid.hidden = false;
    emptyState.hidden = true;

    for (const memory of visibleItems) {
      grid.appendChild(
        buildMemoryCard(memory, {
          rootPrefix: '..',
          onOpen: (m) => viewer.openMemory(m),
        })
      );
    }

    if (loadMoreWrap && loadMoreBtn) {
      loadMoreWrap.hidden = !hasMore;
      loadMoreBtn.textContent = `Load More Memories (${total - showing} remaining)`;
    }
  };

  yearSelect?.addEventListener('change', () => {
    filterState.year = yearSelect.value;
    filterState.page = 1;
    renderFeed();
  });

  tagSelect?.addEventListener('change', () => {
    filterState.tag = tagSelect.value;
    filterState.page = 1;
    renderFeed();
  });

  searchInput?.addEventListener('input', () => {
    filterState.query = searchInput.value;
    filterState.page = 1;
    renderFeed();
  });

  resetBtn?.addEventListener('click', () => {
    filterState.category = 'All';
    filterState.year = 'All';
    filterState.tag = 'All';
    filterState.query = '';
    filterState.page = 1;
    if (yearSelect) yearSelect.value = 'All';
    if (tagSelect) tagSelect.value = 'All';
    if (searchInput) searchInput.value = '';
    renderCategoryTabs();
    renderFeed();
  });

  loadMoreBtn?.addEventListener('click', () => {
    filterState.page += 1;
    renderFeed();
  });

  renderCategoryTabs();
  renderFeed();
}

document.addEventListener('DOMContentLoaded', initMemoriesPage);
