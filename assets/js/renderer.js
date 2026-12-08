import { isSafeHttpOrRelativeUrl, resolveAssetUrl } from './dataService.js';
import { getHomepagePreviewMemories } from './memoriesService.js';
import { buildMemoryCard } from './memoryViewer.js';
import { buildPlatformIconContainer, getVisibleDigitalPlatforms } from './digitalPresenceService.js';
import {
  extractJournalCategories,
  formatJournalDate,
  getPublishedJournalEntries,
  sortJournalChronologically,
} from './journalService.js';

function createEl(tag, className, textContent) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== undefined && textContent !== null) {
    el.textContent = String(textContent);
  }
  return el;
}

function getInitials(name) {
  if (!name || typeof name !== 'string' || name.startsWith('[')) return 'YN';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'YN';
  return parts
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
}

function bindImageWithFallback(imgEl, src, fallbackEl, rootPrefix = '.') {
  if (!imgEl) return;
  if (fallbackEl) fallbackEl.hidden = true;
  imgEl.hidden = false;

  const resolved = resolveAssetUrl(src, rootPrefix);
  if (!resolved) {
    imgEl.hidden = true;
    if (fallbackEl) fallbackEl.hidden = false;
    return;
  }

  imgEl.onerror = () => {
    imgEl.hidden = true;
    if (fallbackEl) fallbackEl.hidden = false;
  };
  imgEl.src = resolved;
}

function buildConfiguredExternalLinks(profile, digitalPresence) {
  const map = new Map();

  for (const item of getVisibleDigitalPlatforms(digitalPresence)) {
    map.set(item.url, {
      label: item.displayTitle || item.platformName,
      url: item.url,
    });
  }

  const socialList = Array.isArray(profile?.socialLinks) ? profile.socialLinks : [];
  for (const item of socialList) {
    if (item && isSafeHttpOrRelativeUrl(item.url) && /^https?:\/\//i.test(item.url)) {
      if (!map.has(item.url)) {
        map.set(item.url, { label: item.label || 'Profile', url: item.url });
      }
    }
  }

  if (isSafeHttpOrRelativeUrl(profile?.github) && /^https?:\/\//i.test(profile.github)) {
    if (!map.has(profile.github)) {
      map.set(profile.github, { label: 'GitHub', url: profile.github });
    }
  }

  return Array.from(map.values());
}

export function renderMetadata(profile, settings) {
  const siteTitle =
    settings.siteTitle ||
    (profile.name && !profile.name.startsWith('[') ? `${profile.name} — Digital Identity` : 'Personal Portfolio');
  document.title = siteTitle;

  const desc = settings.seoDescription || profile.shortIntro || '';
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc && desc) metaDesc.setAttribute('content', desc);

  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) ogTitle.setAttribute('content', siteTitle);

  const ogDesc = document.querySelector('meta[property="og:description"]');
  if (ogDesc && desc) ogDesc.setAttribute('content', desc);

  const favicon = document.getElementById('site-favicon');
  if (favicon && isSafeHttpOrRelativeUrl(settings.favicon)) {
    favicon.setAttribute('href', settings.favicon);
  }
}

export function renderSectionVisibility(settings) {
  const visibility = settings.sectionVisibility || {};
  const sections = document.querySelectorAll('[data-section]');
  sections.forEach((sec) => {
    const key = sec.getAttribute('data-section');
    const visible = visibility[key] !== false;
    sec.hidden = !visible;
    document.querySelectorAll(`[data-nav="${key}"]`).forEach((navLink) => {
      navLink.hidden = !visible;
    });
  });
}

export function renderHeroSystemStats({ profile, projects, memories, journal, firestoreConnected }) {
  const locEl = document.getElementById('sys-location');
  const countsEl = document.getElementById('sys-published-counts');
  const sourceEl = document.getElementById('sys-data-source');
  const focusEl = document.getElementById('sys-focus');

  if (locEl) locEl.textContent = profile.location || 'West Bengal, India';
  if (countsEl) {
    const pubProjects = Array.isArray(projects) ? projects.filter((p) => p.published !== false).length : 0;
    const pubMemories = Array.isArray(memories?.items) ? memories.items.filter((m) => m.status === 'published').length : 0;
    const pubJournal = Array.isArray(journal?.items) ? journal.items.filter((j) => j.status === 'published').length : 0;
    countsEl.textContent = `${pubProjects} Projects · ${pubMemories} Memories · ${pubJournal} Journal`;
  }
  if (sourceEl) {
    sourceEl.textContent = firestoreConnected ? 'Cloud Sync Active' : 'Static Node Mode';
  }
  if (focusEl) {
    const interests = Array.isArray(profile.interests) ? profile.interests : [];
    focusEl.textContent = interests.slice(0, 3).join(' · ') || 'Software · AI · Civil Eng.';
  }

  // Hero featured projects quick strip
  const featuredWrap = document.getElementById('hero-featured-strip');
  const featuredGrid = document.getElementById('hero-featured-grid');
  if (featuredWrap && featuredGrid) {
    const featuredProjects = (Array.isArray(projects) ? projects : [])
      .filter((p) => p && p.published !== false)
      .sort((a, b) => {
        if (Boolean(a.featured) !== Boolean(b.featured)) return a.featured ? -1 : 1;
        return (a.order ?? 999) - (b.order ?? 999);
      })
      .slice(0, 3);

    featuredGrid.replaceChildren();
    if (featuredProjects.length === 0) {
      featuredWrap.hidden = true;
    } else {
      featuredWrap.hidden = false;
      for (const proj of featuredProjects) {
        const card = createEl('a', 'hero-featured-card');
        card.href = '#projects';
        card.appendChild(createEl('span', 'hero-featured-meta', `${proj.status || 'Active'}${proj.featured ? ' · Featured' : ''}`));
        card.appendChild(createEl('h3', 'hero-featured-title', proj.name || 'Project'));
        card.appendChild(createEl('p', 'hero-featured-desc', proj.description || ''));
        featuredGrid.appendChild(card);
      }
    }
  }
}

export function renderProfile(profile, education, digitalPresence) {
  const displayName = profile.name || '[YOUR NAME]';
  const brandText = displayName.startsWith('[') ? 'Portfolio' : displayName;

  const navBrand = document.getElementById('nav-brand');
  const drawerBrand = document.getElementById('drawer-brand');
  if (navBrand) navBrand.textContent = brandText;
  if (drawerBrand) drawerBrand.textContent = brandText;

  const primaryEdu =
    Array.isArray(education) && education.length > 0 ? education[0].qualification : 'Diploma in Civil Engineering';
  const kicker = document.getElementById('hero-kicker');
  if (kicker) {
    kicker.textContent = `${profile.location || 'West Bengal, India'} · ${primaryEdu}`;
  }

  const heroName = document.getElementById('hero-name');
  if (heroName) heroName.textContent = displayName;

  const heroHeadline = document.getElementById('hero-headline');
  if (heroHeadline) heroHeadline.textContent = profile.headline || 'Building systems where structural discipline meets modern software.';

  const heroTitle = document.getElementById('hero-title');
  if (heroTitle) heroTitle.textContent = profile.title || 'Student | Aspiring Developer | Technology Enthusiast';

  const heroIntro = document.getElementById('hero-intro');
  if (heroIntro) heroIntro.textContent = profile.shortIntro || '';

  const initials = document.getElementById('hero-initials');
  if (initials) initials.textContent = getInitials(displayName);

  const heroPhoto = document.getElementById('hero-photo');
  const heroFallback = document.getElementById('hero-photo-fallback');
  if (heroPhoto) {
    heroPhoto.alt = displayName.startsWith('[') ? 'Profile portrait' : `${displayName} portrait`;
    bindImageWithFallback(heroPhoto, profile.photo || './assets/images/cyber-portrait.jpg', heroFallback);
  }

  const aboutPhoto = document.getElementById('about-photo');
  const aboutFallback = document.getElementById('about-photo-fallback');
  if (aboutPhoto) {
    bindImageWithFallback(aboutPhoto, profile.aboutImage || './assets/images/cyber-workspace.jpg', aboutFallback);
  }

  const aboutHeadline = document.getElementById('about-headline');
  if (aboutHeadline) aboutHeadline.textContent = profile.headline || '';

  const aboutBio = document.getElementById('about-bio');
  if (aboutBio) aboutBio.textContent = profile.bio || '';

  const aboutLocation = document.getElementById('about-location');
  if (aboutLocation) aboutLocation.textContent = profile.location || 'West Bengal, India';

  const aboutEdu = document.getElementById('about-education');
  if (aboutEdu) aboutEdu.textContent = primaryEdu;

  const aboutInterests = document.getElementById('about-interests');
  if (aboutInterests) {
    const interests = Array.isArray(profile.interests) ? profile.interests : [];
    aboutInterests.textContent = interests.length > 0 ? interests.join(' · ') : 'Technology · Software Development';
  }

  const externalLinks = buildConfiguredExternalLinks(profile, digitalPresence);

  const heroSocials = document.getElementById('hero-socials');
  if (heroSocials) {
    heroSocials.replaceChildren();
    heroSocials.hidden = externalLinks.length === 0;
    for (const link of externalLinks.slice(0, 5)) {
      const a = createEl('a', 'text-link', link.label);
      a.href = link.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      heroSocials.appendChild(a);
    }
  }

  const contactEmail = document.getElementById('contact-email-display');
  if (contactEmail) {
    contactEmail.replaceChildren();
    if (profile.email && !profile.email.startsWith('[')) {
      const mailLink = createEl('a', 'text-link', profile.email);
      mailLink.href = `mailto:${profile.email}`;
      contactEmail.appendChild(mailLink);
    } else {
      contactEmail.textContent = profile.email || '[YOUR EMAIL]';
    }
  }

  const contactLocation = document.getElementById('contact-location-display');
  if (contactLocation) contactLocation.textContent = profile.location || 'West Bengal, India';

  const contactSocialsRow = document.getElementById('contact-socials-row');
  const contactSocials = document.getElementById('contact-socials-display');
  if (contactSocials && contactSocialsRow) {
    contactSocials.replaceChildren();
    contactSocialsRow.hidden = externalLinks.length === 0;
    for (const link of externalLinks.slice(0, 6)) {
      const a = createEl('a', 'text-link', link.label);
      a.href = link.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      contactSocials.appendChild(a);
    }
  }

  const footerName = document.getElementById('footer-name');
  if (footerName) footerName.textContent = displayName;

  const footerYear = document.getElementById('footer-year');
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());

  const footerSocials = document.getElementById('footer-socials');
  if (footerSocials) {
    footerSocials.replaceChildren();
    for (const link of externalLinks.slice(0, 5)) {
      const a = createEl('a', '', link.label);
      a.href = link.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      footerSocials.appendChild(a);
    }
  }
}

export function renderFooter(settings) {
  const note = document.getElementById('footer-note');
  if (note) {
    const txt = (settings.footerText || '').trim();
    note.textContent = txt;
    note.hidden = !txt;
  }
}

export function renderSkills(skillsData, activeCategory, onCategoryChange, settings = {}) {
  const section = document.getElementById('skills');
  const filterBar = document.getElementById('skills-filter-bar');
  const grid = document.getElementById('skills-grid');
  if (!section || !filterBar || !grid) return;

  const isEnabled = settings?.sectionVisibility?.skills !== false;
  const categories = Array.isArray(skillsData?.categories) ? skillsData.categories : [];
  const items = Array.isArray(skillsData?.items)
    ? [...skillsData.items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    : [];

  if (!isEnabled || items.length === 0) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  filterBar.replaceChildren();
  const allCategories = ['All', ...categories];
  for (const cat of allCategories) {
    const btn = createEl('button', `filter-tab${activeCategory === cat ? ' is-active' : ''}`, cat);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(activeCategory === cat));
    btn.addEventListener('click', () => onCategoryChange(cat));
    filterBar.appendChild(btn);
  }

  const filtered = activeCategory === 'All' ? items : items.filter((s) => s.category === activeCategory);
  grid.replaceChildren();

  const grouped = new Map();
  for (const skill of filtered) {
    const cat = skill.category || 'Technical';
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(skill);
  }

  for (const [catName, list] of grouped.entries()) {
    const group = createEl('div', 'skills-group');
    group.appendChild(createEl('h3', 'skills-group-title', catName));
    const ul = createEl('ul', 'skills-group-list');
    for (const s of list) {
      ul.appendChild(createEl('li', 'skills-group-item', s.name));
    }
    group.appendChild(ul);
    grid.appendChild(group);
  }
}

export function renderProjects(projects, filterMode, onOpenProject) {
  const showcase = document.getElementById('projects-showcase');
  const empty = document.getElementById('projects-empty');
  const filterBar = document.getElementById('projects-filter-bar');
  if (!showcase || !empty) return;

  const visibleProjects = (Array.isArray(projects) ? projects : []).filter((p) => p && p.published !== false);

  const sorted = [...visibleProjects].sort((a, b) => {
    if (Boolean(a.featured) !== Boolean(b.featured)) {
      return a.featured ? -1 : 1;
    }
    return (a.order ?? 999) - (b.order ?? 999);
  });

  const hasFeatured = sorted.some((p) => Boolean(p.featured));
  if (filterBar) filterBar.hidden = sorted.length === 0 || !hasFeatured;

  const filtered = filterMode === 'featured' ? sorted.filter((p) => Boolean(p.featured)) : sorted;
  showcase.replaceChildren();

  if (filtered.length === 0) {
    showcase.hidden = true;
    empty.hidden = false;
    return;
  }

  showcase.hidden = false;
  empty.hidden = true;

  const buildLinks = (project) => {
    const actions = createEl('div', 'project-actions');
    const detailsBtn = createEl('button', 'card-action-btn', 'Inspect Build');
    detailsBtn.type = 'button';
    detailsBtn.addEventListener('click', () => onOpenProject(project));
    actions.appendChild(detailsBtn);

    if (isSafeHttpOrRelativeUrl(project.liveUrl)) {
      const live = createEl('a', 'text-link', 'Live Site');
      live.href = project.liveUrl;
      live.target = '_blank';
      live.rel = 'noopener noreferrer';
      actions.appendChild(live);
    }

    if (isSafeHttpOrRelativeUrl(project.githubUrl)) {
      const gh = createEl('a', 'text-link', 'Source Repo');
      gh.href = project.githubUrl;
      gh.target = '_blank';
      gh.rel = 'noopener noreferrer';
      actions.appendChild(gh);
    }

    return actions;
  };

  const [lead, ...rest] = filtered;
  if (lead) {
    const feature = createEl('article', 'project-feature hud-frame');
    const media = createEl('div', 'project-feature-media');
    const img = document.createElement('img');
    img.alt = `${lead.name || 'Project'} preview`;
    img.loading = 'lazy';
    img.setAttribute('referrerpolicy', 'no-referrer');
    const fallback = createEl('div', 'image-fallback');
    fallback.hidden = true;
    fallback.appendChild(createEl('span', 'fallback-caption', lead.name || 'Project'));
    bindImageWithFallback(img, lead.image || './assets/images/cyber-project.jpg', fallback);
    media.append(img, fallback);
    feature.appendChild(media);

    const body = createEl('div', 'project-feature-body');
    const metaParts = [lead.status || 'Completed'];
    if (lead.featured) metaParts.push('Featured Build');
    body.appendChild(createEl('p', 'project-meta', metaParts.join(' · ')));
    body.appendChild(createEl('h3', 'project-feature-title', lead.name || 'Untitled Project'));
    body.appendChild(createEl('p', 'project-desc', lead.description || ''));
    const techs = Array.isArray(lead.technologies) ? lead.technologies : [];
    if (techs.length > 0) {
      body.appendChild(createEl('p', 'project-tech', techs.join(' · ')));
    }
    body.appendChild(buildLinks(lead));
    feature.appendChild(body);
    showcase.appendChild(feature);
  }

  if (rest.length > 0) {
    const grid = createEl('div', 'projects-grid');
    for (const project of rest) {
      const item = createEl('article', 'project-item');

      const thumb = createEl('div', 'project-thumb');
      const img = document.createElement('img');
      img.alt = `${project.name || 'Project'} preview`;
      img.loading = 'lazy';
      img.setAttribute('referrerpolicy', 'no-referrer');
      const fallback = createEl('div', 'image-fallback');
      fallback.hidden = true;
      fallback.appendChild(createEl('span', 'fallback-caption', project.name || 'Project'));
      bindImageWithFallback(img, project.image || './assets/images/cyber-project.jpg', fallback);
      thumb.append(img, fallback);
      item.appendChild(thumb);

      const metaParts = [project.status || 'Completed'];
      if (project.featured) metaParts.push('Featured');
      item.appendChild(createEl('p', 'project-meta', metaParts.join(' · ')));
      item.appendChild(createEl('h3', 'project-title', project.name || 'Untitled Project'));
      item.appendChild(createEl('p', 'project-desc', project.description || ''));

      const techs = Array.isArray(project.technologies) ? project.technologies : [];
      if (techs.length > 0) {
        item.appendChild(createEl('p', 'project-tech', techs.join(' · ')));
      }

      item.appendChild(buildLinks(project));
      grid.appendChild(item);
    }
    showcase.appendChild(grid);
  }
}

export function renderEducation(education, settings = {}) {
  const block = document.getElementById('education-block');
  const list = document.getElementById('education-list');
  if (!block || !list) return;

  const isEnabled = settings?.sectionVisibility?.education !== false;
  const sorted = [...education].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

  if (!isEnabled || sorted.length === 0) {
    block.hidden = true;
    return;
  }

  block.hidden = false;
  list.replaceChildren();

  for (const edu of sorted) {
    const row = createEl('article', 'timeline-item');
    const years = [edu.startYear, edu.endYear].filter(Boolean).join(' – ') || 'Current';
    row.appendChild(createEl('div', 'timeline-dates', years));

    const content = createEl('div');
    content.appendChild(createEl('h4', 'timeline-title', edu.qualification || 'Qualification'));
    const orgParts = [edu.institution, edu.specialization, edu.location].filter(Boolean);
    if (orgParts.length > 0) {
      content.appendChild(createEl('p', 'timeline-org', orgParts.join(' · ')));
    }
    if (edu.details) {
      content.appendChild(createEl('p', 'timeline-desc', edu.details));
    }

    row.appendChild(content);
    list.appendChild(row);
  }
}

export function renderAchievements(achievements, onOpenCertificate, settings = {}) {
  const section = document.getElementById('achievements');
  const grid = document.getElementById('achievements-grid');
  if (!section || !grid) return;

  const isEnabled = settings?.sectionVisibility?.achievements !== false;
  if (!isEnabled || achievements.length === 0) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  grid.replaceChildren();

  for (const item of achievements) {
    const entry = createEl('article', 'editorial-entry');
    const meta = [item.issuer, item.date].filter(Boolean).join(' · ');
    if (meta) entry.appendChild(createEl('p', 'achievement-meta', meta));
    entry.appendChild(createEl('h3', 'achievement-title', item.title || 'Achievement'));
    if (item.description) {
      entry.appendChild(createEl('p', 'achievement-desc', item.description));
    }

    if (isSafeHttpOrRelativeUrl(item.certificateUrl)) {
      const isPdf = item.certificateUrl.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        const a = createEl('a', 'text-link', 'Open Certificate PDF');
        a.href = item.certificateUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        entry.appendChild(a);
      } else {
        const btn = createEl('button', 'card-action-btn', 'View Certificate');
        btn.type = 'button';
        btn.addEventListener('click', () => onOpenCertificate(item));
        entry.appendChild(btn);
      }
    }

    grid.appendChild(entry);
  }
}

export function renderExperience(experience, settings = {}) {
  const section = document.getElementById('experience');
  const list = document.getElementById('experience-list');
  if (!section || !list) return;

  const isEnabled = settings?.sectionVisibility?.experience !== false;
  if (!isEnabled || experience.length === 0) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  list.replaceChildren();

  for (const exp of experience) {
    const row = createEl('article', 'timeline-item');
    const dates = [exp.startDate, exp.endDate || 'Present'].filter(Boolean).join(' – ');
    row.appendChild(createEl('div', 'timeline-dates', dates || 'Dates not set'));

    const content = createEl('div');
    content.appendChild(createEl('h3', 'timeline-title', exp.position || 'Role'));
    content.appendChild(createEl('p', 'timeline-org', exp.organization || ''));
    if (exp.description) {
      content.appendChild(createEl('p', 'timeline-desc', exp.description));
    }

    row.appendChild(content);
    list.appendChild(row);
  }
}

export function renderMemoriesPreview(memoriesData, onOpenMemory) {
  const grid = document.getElementById('memories-preview-grid');
  const empty = document.getElementById('memories-preview-empty');
  if (!grid || !empty) return;

  const previewItems = getHomepagePreviewMemories(memoriesData, 6);
  grid.replaceChildren();

  if (previewItems.length === 0) {
    grid.hidden = true;
    empty.hidden = false;
    return;
  }

  grid.hidden = false;
  empty.hidden = true;

  for (const memory of previewItems) {
    grid.appendChild(
      buildMemoryCard(memory, {
        rootPrefix: '.',
        onOpen: onOpenMemory,
      })
    );
  }
}

export function buildJournalCard(entry, { rootPrefix = '.', onOpen } = {}) {
  const card = createEl('article', 'journal-card');
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `Read article: ${entry.title}`);

  const coverWrap = createEl('div', 'journal-cover');
  const img = document.createElement('img');
  img.alt = entry.title;
  img.loading = 'lazy';
  img.setAttribute('referrerpolicy', 'no-referrer');
  const fallback = createEl('div', 'image-fallback');
  fallback.hidden = true;
  fallback.appendChild(createEl('span', 'fallback-caption', entry.category || 'Journal'));
  bindImageWithFallback(
    img,
    entry.coverImage || './assets/images/journal/cyber-journal.jpg',
    fallback,
    rootPrefix
  );
  coverWrap.append(img, fallback);
  card.appendChild(coverWrap);

  const body = createEl('div', 'journal-body');
  const metaParts = [entry.category, formatJournalDate(entry.publishedAt), entry.readingTime];
  if (entry.featured) metaParts.push('Featured');
  body.appendChild(createEl('p', 'journal-meta', metaParts.filter(Boolean).join(' · ')));
  body.appendChild(createEl('h3', 'journal-title', entry.title));
  body.appendChild(createEl('p', 'journal-excerpt', entry.excerpt));
  body.appendChild(createEl('span', 'journal-read-more', 'Read Entry \u2192'));
  card.appendChild(body);

  const handleOpen = () => onOpen?.(entry);
  card.addEventListener('click', handleOpen);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpen();
    }
  });

  return card;
}

export function renderJournalPreview(journalData, activeCategory = 'All', onCategoryChange, onOpenEntry) {
  const grid = document.getElementById('journal-preview-grid');
  const filterBar = document.getElementById('journal-filter-bar');
  const empty = document.getElementById('journal-empty');
  if (!grid || !empty) return;

  const published = sortJournalChronologically(getPublishedJournalEntries(journalData));
  grid.replaceChildren();

  if (published.length === 0) {
    grid.hidden = true;
    if (filterBar) filterBar.hidden = true;
    empty.hidden = false;
    return;
  }

  grid.hidden = false;
  empty.hidden = true;

  const categories = extractJournalCategories(published, journalData?.categories || []);
  if (filterBar) {
    if (categories.length > 1) {
      filterBar.hidden = false;
      filterBar.replaceChildren();
      for (const cat of ['All', ...categories]) {
        const btn = createEl('button', `filter-tab${activeCategory === cat ? ' is-active' : ''}`, cat);
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(activeCategory === cat));
        btn.addEventListener('click', () => onCategoryChange?.(cat));
        filterBar.appendChild(btn);
      }
    } else {
      filterBar.hidden = true;
    }
  }

  const filtered = activeCategory === 'All' ? published : published.filter((item) => item.category === activeCategory);
  for (const entry of filtered.slice(0, 6)) {
    grid.appendChild(
      buildJournalCard(entry, {
        rootPrefix: '.',
        onOpen: onOpenEntry,
      })
    );
  }
}

export function renderDigitalPresence(digitalPresenceData, activeCategory = 'All', onCategoryChange) {
  const directory = document.getElementById('dp-directory');
  const filterBar = document.getElementById('dp-filter-bar');
  const empty = document.getElementById('dp-empty');
  if (!directory || !empty) return;

  const visibleItems = getVisibleDigitalPlatforms(digitalPresenceData);
  directory.replaceChildren();

  if (visibleItems.length === 0) {
    directory.hidden = true;
    if (filterBar) filterBar.hidden = true;
    empty.hidden = false;
    return;
  }

  directory.hidden = false;
  empty.hidden = true;

  const usedCategories = Array.from(new Set(visibleItems.map((item) => item.category).filter(Boolean)));
  if (filterBar) {
    if (usedCategories.length > 1) {
      filterBar.hidden = false;
      filterBar.replaceChildren();
      for (const cat of ['All', ...usedCategories]) {
        const btn = createEl('button', `filter-tab${activeCategory === cat ? ' is-active' : ''}`, cat);
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(activeCategory === cat));
        btn.addEventListener('click', () => onCategoryChange?.(cat));
        filterBar.appendChild(btn);
      }
    } else {
      filterBar.hidden = true;
    }
  }

  const filtered =
    activeCategory === 'All' ? visibleItems : visibleItems.filter((item) => item.category === activeCategory);

  for (const item of filtered) {
    const row = createEl('article', 'dp-row');
    const main = createEl('div', 'dp-row-main');
    main.appendChild(buildPlatformIconContainer(item, '.'));

    const textCol = createEl('div', 'dp-row-text');
    const metaParts = [item.category];
    if (item.featured) metaParts.push('Featured');
    if (item.displayTitle && item.displayTitle !== item.platformName) {
      metaParts.unshift(item.platformName);
    }
    textCol.appendChild(createEl('p', 'dp-meta', metaParts.filter(Boolean).join(' · ')));
    textCol.appendChild(createEl('h3', 'dp-title', item.displayTitle || item.platformName));
    if (item.description) {
      textCol.appendChild(createEl('p', 'dp-desc', item.description));
    }
    main.appendChild(textCol);

    const visitLink = createEl('a', 'dp-visit-link', 'Visit \u2197');
    visitLink.href = item.url;
    visitLink.target = '_blank';
    visitLink.rel = 'noopener noreferrer';
    visitLink.setAttribute('aria-label', `Visit ${item.displayTitle || item.platformName} (opens in new tab)`);

    row.append(main, visitLink);
    directory.appendChild(row);
  }
}
