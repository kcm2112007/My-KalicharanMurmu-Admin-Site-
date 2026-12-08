import { loadPortfolioData, isSafeHttpOrRelativeUrl, resolveAssetUrl } from './dataService.js';
import { initTheme } from './theme.js';
import { initContactForm } from './contactForm.js';
import { initMemoryViewer } from './memoryViewer.js';
import { formatJournalDate } from './journalService.js';
import {
  renderMetadata,
  renderSectionVisibility,
  renderHeroSystemStats,
  renderProfile,
  renderFooter,
  renderSkills,
  renderProjects,
  renderEducation,
  renderAchievements,
  renderExperience,
  renderMemoriesPreview,
  renderJournalPreview,
  renderDigitalPresence,
} from './renderer.js';

let portfolioState = null;
let activeSkillCategory = 'All';
let activeProjectFilter = 'all';
let activeDigitalCategory = 'All';
let activeJournalCategory = 'All';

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

  drawer.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', closeDrawer);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !drawer.hidden) {
      closeDrawer();
    }
  });
}

export function setupDetailModal(rootPrefix = '.') {
  const modal = document.getElementById('detail-modal');
  const backdrop = document.getElementById('detail-modal-backdrop');
  const closeBtn = document.getElementById('modal-close');
  const modalMeta = document.getElementById('modal-meta');
  const modalTitle = document.getElementById('modal-title');
  const modalBody = document.getElementById('modal-body');

  if (!modal || !modalMeta || !modalTitle || !modalBody) {
    return { openProject: () => {}, openCertificate: () => {}, openJournalEntry: () => {} };
  }

  const closeModal = () => {
    modal.hidden = true;
    document.body.style.overflow = '';
  };

  closeBtn?.addEventListener('click', closeModal);
  backdrop?.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) {
      closeModal();
    }
  });

  const openProject = (project) => {
    const meta = [project.status || 'Completed'];
    if (project.featured) meta.push('Featured Build');
    modalMeta.textContent = meta.join(' · ');
    modalTitle.textContent = project.name || 'Project Details';
    modalBody.replaceChildren();

    const imgUrl = resolveAssetUrl(project.image || './assets/images/cyber-project.jpg', rootPrefix);
    if (imgUrl) {
      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = project.name || 'Project preview';
      img.className = 'modal-media';
      img.setAttribute('referrerpolicy', 'no-referrer');
      modalBody.appendChild(img);
    }

    const desc = document.createElement('p');
    desc.textContent = project.description || '';
    modalBody.appendChild(desc);

    if (Array.isArray(project.technologies) && project.technologies.length > 0) {
      const tech = document.createElement('p');
      tech.className = 'project-tech';
      tech.textContent = `Technologies: ${project.technologies.join(' · ')}`;
      modalBody.appendChild(tech);
    }

    const linksRow = document.createElement('div');
    linksRow.className = 'modal-links';
    if (isSafeHttpOrRelativeUrl(project.liveUrl)) {
      const live = document.createElement('a');
      live.href = project.liveUrl;
      live.target = '_blank';
      live.rel = 'noopener noreferrer';
      live.className = 'btn btn-primary';
      live.textContent = 'Open Live Website';
      linksRow.appendChild(live);
    }
    if (isSafeHttpOrRelativeUrl(project.githubUrl)) {
      const gh = document.createElement('a');
      gh.href = project.githubUrl;
      gh.target = '_blank';
      gh.rel = 'noopener noreferrer';
      gh.className = 'btn btn-secondary';
      gh.textContent = 'View GitHub Repository';
      linksRow.appendChild(gh);
    }
    if (linksRow.childElementCount > 0) {
      modalBody.appendChild(linksRow);
    }

    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  };

  const openCertificate = (item) => {
    modalMeta.textContent = [item.issuer, item.date].filter(Boolean).join(' · ');
    modalTitle.textContent = item.title || 'Certificate';
    modalBody.replaceChildren();

    const certUrl = resolveAssetUrl(item.certificateUrl, rootPrefix);
    if (certUrl) {
      const img = document.createElement('img');
      img.src = certUrl;
      img.alt = item.title || 'Certificate image';
      img.className = 'modal-media';
      img.setAttribute('referrerpolicy', 'no-referrer');
      modalBody.appendChild(img);
    }

    if (item.description) {
      const desc = document.createElement('p');
      desc.textContent = item.description;
      modalBody.appendChild(desc);
    }

    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  };

  const openJournalEntry = (entry) => {
    modalMeta.textContent = [
      entry.category,
      formatJournalDate(entry.publishedAt),
      entry.readingTime,
    ]
      .filter(Boolean)
      .join(' · ');
    modalTitle.textContent = entry.title || 'Journal Entry';
    modalBody.replaceChildren();

    const coverUrl = resolveAssetUrl(entry.coverImage || './assets/images/journal/cyber-journal.jpg', rootPrefix);
    if (coverUrl) {
      const img = document.createElement('img');
      img.src = coverUrl;
      img.alt = entry.title || 'Journal cover';
      img.className = 'modal-media';
      img.setAttribute('referrerpolicy', 'no-referrer');
      modalBody.appendChild(img);
    }

    const prose = document.createElement('div');
    prose.className = 'journal-article-prose';
    const blocks = String(entry.content || '')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const block of blocks) {
      const p = document.createElement('p');
      p.textContent = block;
      prose.appendChild(p);
    }
    modalBody.appendChild(prose);

    if (Array.isArray(entry.tags) && entry.tags.length > 0) {
      const tagsEl = document.createElement('p');
      tagsEl.className = 'project-tech';
      tagsEl.textContent = entry.tags.map((t) => `#${t}`).join(' · ');
      modalBody.appendChild(tagsEl);
    }

    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  };

  return { openProject, openCertificate, openJournalEntry };
}

function setupScrollSpy() {
  const navLinks = Array.from(document.querySelectorAll('.primary-nav .nav-link'));
  if (navLinks.length === 0 || typeof IntersectionObserver === 'undefined') return;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const id = entry.target.getAttribute('id');
          navLinks.forEach((link) => {
            link.classList.toggle('is-active', link.getAttribute('href') === `#${id}`);
          });
        }
      }
    },
    { rootMargin: '-30% 0px -60% 0px' }
  );

  document.querySelectorAll('main section[id]').forEach((sec) => observer.observe(sec));
}

async function init() {
  setupMobileDrawer();
  const { openProject, openCertificate, openJournalEntry } = setupDetailModal('.');
  const memoryViewer = initMemoryViewer({ rootPrefix: '.' });

  portfolioState = await loadPortfolioData('./data');
  const {
    profile,
    projects,
    skills,
    education,
    achievements,
    experience,
    memories,
    journal,
    digitalPresence,
    settings,
    firestoreConnected,
  } = portfolioState;

  initTheme(settings.defaultTheme || 'dark');
  renderMetadata(profile, settings);
  renderSectionVisibility(settings);
  renderProfile(profile, education, digitalPresence);
  renderHeroSystemStats({ profile, projects, memories, journal, firestoreConnected });
  renderFooter(settings);

  const updateSkills = (category) => {
    activeSkillCategory = category;
    renderSkills(skills, activeSkillCategory, updateSkills, settings);
  };
  updateSkills('All');

  const projectFilterBtns = document.querySelectorAll('[data-project-filter]');
  const updateProjects = (filter) => {
    activeProjectFilter = filter;
    projectFilterBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-project-filter') === filter);
    });
    renderProjects(projects, activeProjectFilter, openProject);
  };
  projectFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => updateProjects(btn.getAttribute('data-project-filter') || 'all'));
  });
  updateProjects('all');

  renderEducation(education, settings);
  renderAchievements(achievements, openCertificate, settings);
  renderExperience(experience, settings);
  renderMemoriesPreview(memories, (memory) => memoryViewer.openMemory(memory));

  const updateJournal = (category) => {
    activeJournalCategory = category;
    renderJournalPreview(journal, activeJournalCategory, updateJournal, openJournalEntry);
  };
  updateJournal('All');

  const updateDigitalPresence = (category) => {
    activeDigitalCategory = category;
    renderDigitalPresence(digitalPresence, activeDigitalCategory, updateDigitalPresence);
  };
  updateDigitalPresence('All');

  initContactForm(settings);
  setupScrollSpy();
}

document.addEventListener('DOMContentLoaded', init);
