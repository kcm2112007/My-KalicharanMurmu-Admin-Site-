import { FORMSPREE_CONFIG, isValidFormspreeEndpoint } from '../assets/js/config.js';
import { loadPortfolioData, resolveAssetUrl } from '../assets/js/dataService.js';
import { getVisibleDigitalPlatforms } from '../assets/js/digitalPresenceService.js';
import { renderArticleContentInto } from '../assets/js/journalService.js';
import { initMemoryViewer } from '../assets/js/memoryViewer.js';
import {
  changeAdminPassword,
  deleteAdminCollectionEntry,
  downloadBlobFile,
  downloadTextFile,
  fetchSecurityOverview,
  initializeAdminClient,
  loadAdminWorkspace,
  logAdminAuditEvent,
  logoutAdmin,
  observeAdminAuthState,
  reloadCurrentAdminUser,
  requestPasswordReset,
  saveAdminCollectionEntry,
  saveAdminSiteDoc,
  sendVerificationEmailForCurrentUser,
  signInWithEmailAndPassword,
  syncLocalPublicJson,
  verifyCurrentAdminSession,
} from './adminApiClient.js';
import {
  BACKUP_SCHEMA_VERSION,
  buildPublicBackupZipBytes,
  buildValidatedPublicBackup,
} from './backupExportService.js';
import { createDigitalPresenceManager } from './digitalPresenceManager.js';
import { probeImageLoadable, validateImageReference } from './imageReferenceHelper.js';
import { createJournalManager } from './journalManager.js';
import { createMemoryManager } from './memoryManager.js';

const TAB_TITLES = {
  overview: 'Overview',
  profile: 'Profile & Identity',
  projects: 'Projects',
  memories: 'Memories',
  journal: 'Journal',
  'digital-presence': 'Digital Presence',
  education: 'Education',
  achievements: 'Achievements',
  contact: 'Contact Settings',
  settings: 'Website Settings & Backup',
  security: 'Security & Sessions',
};

let contactPreviewState = 'idle';
let memoryManager = null;
let journalManager = null;
let digitalPresenceManager = null;
let viewerInstance = null;
let authUnsubscribe = null;
let activeAuthVerificationSeq = 0;

const state = {
  authenticated: false,
  backendConfigured: false,
  adminSession: null,
  currentFirebaseUser: null,
  security: null,
  loadedCollections: null,
  lastBackupValidation: null,
  data: {
    profile: {},
    projects: [],
    skills: { categories: [], items: [] },
    education: [],
    achievements: [],
    experience: [],
    memories: { categories: [], items: [] },
    journal: { categories: [], items: [] },
    digitalPresence: { categories: [], items: [] },
    settings: {},
  },
};

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

let toastTimer = null;
function showToast(msg, isError = false) {
  const toast = document.getElementById('global-toast');
  if (!toast) return;
  toast.hidden = false;
  toast.textContent = msg;
  toast.className = `global-toast ${isError ? 'is-error' : ''}`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 5000);
}

function setAuthStatus(message, mode = 'info') {
  const banner = document.getElementById('auth-status-banner');
  if (!banner) return;
  if (!message) {
    banner.hidden = true;
    banner.textContent = '';
    banner.className = 'auth-status-banner';
    return;
  }
  banner.hidden = false;
  banner.textContent = message;
  banner.className = `auth-status-banner is-${mode}`;
}

function resetSensitiveAuthInputs() {
  [
    'login-password-input',
    'change-current-password',
    'change-new-password',
    'change-confirm-password',
  ].forEach((id) => {
    const inp = document.getElementById(id);
    if (inp) {
      inp.value = '';
      inp.type = 'password';
    }
  });
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', 'Show password');
    btn.textContent = 'Show';
  });
}

function showAuthGate(statusMessage = '', statusMode = 'info', { view = 'login' } = {}) {
  state.authenticated = false;
  state.adminSession = null;
  document.getElementById('admin-app')?.setAttribute('hidden', '');
  document.getElementById('auth-gate')?.removeAttribute('hidden');

  const views = {
    loading: document.getElementById('auth-loading-panel'),
    config_required: document.getElementById('auth-config-panel'),
    login: document.getElementById('auth-login-panel'),
    forgot: document.getElementById('auth-forgot-panel'),
    verify_email: document.getElementById('auth-verify-email-panel'),
    unauthorized: document.getElementById('auth-unauthorized-panel'),
    backend_error: document.getElementById('auth-backend-error-panel'),
  };

  Object.entries(views).forEach(([key, el]) => {
    if (el) el.hidden = key !== view;
  });

  const eyebrow = document.getElementById('auth-eyebrow-label');
  const subtitle = document.getElementById('auth-subtitle-label');
  if (eyebrow) {
    if (view === 'config_required') eyebrow.textContent = 'ADMIN ACCESS // CONFIG REQUIRED';
    else if (view === 'forgot') eyebrow.textContent = 'ADMIN ACCESS // RECOVERY';
    else if (view === 'verify_email') eyebrow.textContent = 'ADMIN ACCESS // VERIFY EMAIL';
    else if (view === 'unauthorized') eyebrow.textContent = 'ADMIN ACCESS // DENIED';
    else if (view === 'backend_error') eyebrow.textContent = 'ADMIN ACCESS // VERIFICATION ERROR';
    else if (view === 'loading') eyebrow.textContent = 'ADMIN ACCESS // VERIFYING';
    else eyebrow.textContent = 'ADMIN ACCESS // AUTH';
  }
  if (subtitle) {
    if (view === 'config_required') subtitle.textContent = 'FIREBASE CONFIGURATION REQUIRED';
    else if (view === 'forgot') subtitle.textContent = 'FIREBASE PASSWORD RESET';
    else if (view === 'verify_email') subtitle.textContent = 'CONFIRM ADMINISTRATOR EMAIL';
    else if (view === 'unauthorized') subtitle.textContent = 'UNAUTHORIZED ACCOUNT';
    else if (view === 'backend_error') subtitle.textContent = 'VERIFICATION REQUIRED';
    else if (view === 'loading') subtitle.textContent = 'VERIFYING SESSION';
    else subtitle.textContent = 'ADMINISTRATOR SIGN IN';
  }

  resetSensitiveAuthInputs();
  setAuthStatus(statusMessage, statusMode);
}

function showDashboardShell() {
  state.authenticated = true;
  document.getElementById('auth-gate')?.setAttribute('hidden', '');
  document.getElementById('admin-app')?.removeAttribute('hidden');
  const emailEl = document.getElementById('sidebar-admin-email');
  const roleEl = document.getElementById('sidebar-admin-role');
  if (roleEl) {
    roleEl.textContent = 'Verified Admin Session';
  }
  if (emailEl) {
    emailEl.textContent = state.adminSession?.email || state.currentFirebaseUser?.email || 'Portfolio Owner';
  }
}

function confirmAction(message, title = 'Confirm Action') {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-title');
    const msgEl = document.getElementById('confirm-message');
    const okBtn = document.getElementById('confirm-ok-btn');
    const cancelBtn = document.getElementById('confirm-cancel-btn');
    const backdrop = document.getElementById('confirm-modal-backdrop');

    if (!modal || !titleEl || !msgEl || !okBtn || !cancelBtn) {
      resolve(false);
      return;
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    modal.hidden = false;

    const cleanup = (result) => {
      modal.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop?.removeEventListener('click', onCancel);
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    backdrop?.addEventListener('click', onCancel);
  });
}

async function persistSiteDoc(docKey, localFileName, payload, syncDataOverride = null) {
  await saveAdminSiteDoc(docKey, localFileName, payload, syncDataOverride);
}

async function saveCollectionEntry(collectionName, entry, localSyncFile, localData) {
  await saveAdminCollectionEntry(collectionName, entry, localSyncFile, localData);
}

async function deleteCollectionEntry(collectionName, docId, localSyncFile, localData) {
  await deleteAdminCollectionEntry(collectionName, docId, localSyncFile, localData);
}

async function loadAllWorkspaceData({ showNotice = true } = {}) {
  const [baseline, workspaceRes] = await Promise.all([
    loadPortfolioData('../data', { cacheBust: true, skipFirestore: true }),
    loadAdminWorkspace().catch((err) => {
      if (err?.status === 401 || err?.status === 403) throw err;
      return null;
    }),
  ]);

  const workspace = workspaceRes?.workspace || null;
  state.loadedCollections = workspaceRes?.loadedCollections || {
    site_public: false,
    projects: false,
    memories: false,
    journal: false,
  };

  const source = workspace ? { ...baseline, ...workspace } : baseline;
  state.data.profile = source.profile || {};
  state.data.settings = source.settings || {};
  state.data.skills = source.skills || { categories: [], items: [] };
  state.data.education = Array.isArray(source.education) ? source.education : [];
  state.data.achievements = Array.isArray(source.achievements) ? source.achievements : [];
  state.data.experience = Array.isArray(source.experience) ? source.experience : [];
  state.data.digitalPresence = source.digitalPresence || { categories: [], items: [] };
  state.data.projects = Array.isArray(source.projects) ? source.projects : [];
  state.data.memories = source.memories || { categories: [], items: [] };
  state.data.journal = source.journal || { categories: [], items: [] };

  await refreshSecurityPanel({ silent: true });

  const refreshedEl = document.getElementById('last-refreshed-label');
  if (refreshedEl) {
    refreshedEl.textContent = workspace
      ? `Live Firebase Firestore synchronized at ${new Date().toLocaleTimeString()}.`
      : `Firestore unreachable — showing local fallback at ${new Date().toLocaleTimeString()}.`;
  }

  renderAllPanels();
  if (showNotice) {
    showToast(workspace ? 'Firestore workspace synchronized.' : 'Could not reach Firestore; showing local fallback.', !workspace);
  }
}

async function refreshSecurityPanel({ silent = false } = {}) {
  try {
    state.security = await fetchSecurityOverview();
    renderSecurityPanel();
    if (!silent) showToast('Security & sync posture refreshed.');
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      await logoutAdmin();
      showAuthGate('Your administrator session expired or is unauthorized. Sign in again to continue.', 'error', {
        view: 'login',
      });
    } else if (!silent) {
      showToast(err.message || 'Could not load security overview.', true);
    }
  }
}

function switchProfileSubtab(subKey = 'biography') {
  document.querySelectorAll('[data-profile-subtab]').forEach((btn) => {
    const active = btn.getAttribute('data-profile-subtab') === subKey;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  ['biography', 'skills', 'experience'].forEach((key) => {
    const subpanel = document.getElementById(`profile-subpanel-${key}`);
    if (subpanel) subpanel.hidden = key !== subKey;
  });
}

function switchSettingsSubtab(subKey = 'general') {
  document.querySelectorAll('[data-settings-subtab]').forEach((btn) => {
    const active = btn.getAttribute('data-settings-subtab') === subKey;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  ['general', 'backup'].forEach((key) => {
    const subpanel = document.getElementById(`settings-subpanel-${key}`);
    if (subpanel) subpanel.hidden = key !== subKey;
  });
  if (subKey === 'backup') {
    renderBackupPanel();
  }
}

function switchTab(tabKey) {
  let targetTab = tabKey;
  if (tabKey === 'skills' || tabKey === 'experience') {
    targetTab = 'profile';
    switchProfileSubtab(tabKey);
  }
  document.querySelectorAll('.sidebar-link[data-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-tab') === targetTab);
  });
  document.querySelectorAll('.panel[data-panel]').forEach((panel) => {
    panel.hidden = panel.getAttribute('data-panel') !== targetTab;
  });
  const heading = document.getElementById('panel-heading');
  if (heading) heading.textContent = TAB_TITLES[targetTab] || 'Overview';

  if (targetTab === 'security') {
    refreshSecurityPanel({ silent: true });
  } else if (targetTab === 'settings') {
    renderBackupPanel();
  }

  document.getElementById('admin-sidebar')?.classList.remove('is-open');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (backdrop) backdrop.hidden = true;
}

function renderOverview() {
  const projects = state.data.projects || [];
  const pubProjects = projects.filter((p) => p.published !== false).length;
  const memories = state.data.memories?.items || [];
  const pubMem = memories.filter((m) => m.status === 'published').length;
  const journal = state.data.journal?.items || [];
  const pubJournal = journal.filter((j) => j.status === 'published').length;
  const dp = state.data.digitalPresence || { items: [] };
  const pubDp = getVisibleDigitalPlatforms(dp).length;

  document.getElementById('stat-projects').textContent = `${pubProjects} / ${projects.length}`;
  document.getElementById('stat-memories').textContent = `${pubMem} / ${memories.length}`;
  document.getElementById('stat-journal').textContent = `${pubJournal} / ${journal.length}`;
  document.getElementById('stat-platforms').textContent = `${pubDp} / ${(dp.items || []).length}`;
}

let lastValidProfilePreviewSrc = '../assets/images/cyber-portrait.jpg';
let activeLocalPreviewBlobUrl = '';

function setProfileImageStatus(message = '', tone = 'info') {
  const statusEl = document.getElementById('profile-upload-status');
  if (!statusEl) return;
  statusEl.hidden = !message;
  statusEl.textContent = message;
  statusEl.className = `upload-status-text${tone === 'error' ? ' is-error' : tone === 'success' ? ' is-success' : ''}`;
}

function renderProfileForm() {
  const p = state.data.profile || {};
  document.getElementById('prof-name').value = p.name || '';
  document.getElementById('prof-title').value = p.title || '';
  document.getElementById('prof-location').value = p.location || '';
  document.getElementById('prof-email').value = p.email || '';
  document.getElementById('prof-headline').value = p.headline || '';
  document.getElementById('prof-intro').value = p.shortIntro || '';
  document.getElementById('prof-bio').value = p.bio || '';
  document.getElementById('prof-interests').value = Array.isArray(p.interests) ? p.interests.join(', ') : '';
  document.getElementById('profile-photo-url').value = p.photo || '';

  const preview = document.getElementById('profile-photo-preview');
  if (preview) {
    const rawPath = p.photo || './assets/images/cyber-portrait.jpg';
    const resolved = resolveAssetUrl(rawPath, '..');
    preview.src = resolved;
    lastValidProfilePreviewSrc = resolved;
  }
  setProfileImageStatus('');
  renderSocialEditor(Array.isArray(p.socialLinks) ? p.socialLinks : []);
}

function renderSocialEditor(links) {
  const container = document.getElementById('social-links-editor');
  if (!container) return;
  container.replaceChildren();

  links.forEach((item, idx) => {
    const row = createEl('div', 'dynamic-row');
    const labelInput = createEl('input', 'form-input');
    labelInput.type = 'text';
    labelInput.placeholder = 'Platform';
    labelInput.value = item.label || '';
    labelInput.dataset.socialLabel = String(idx);

    const urlInput = createEl('input', 'form-input');
    urlInput.type = 'url';
    urlInput.placeholder = 'https://...';
    urlInput.value = item.url || '';
    urlInput.dataset.socialUrl = String(idx);

    const removeBtn = createEl('button', 'btn btn-secondary btn-sm', 'Remove');
    removeBtn.type = 'button';
    removeBtn.addEventListener('click', () => {
      renderSocialEditor(collectSocialEditor().filter((_, i) => i !== idx));
    });

    row.append(labelInput, urlInput, removeBtn);
    container.appendChild(row);
  });
}

function collectSocialEditor() {
  const container = document.getElementById('social-links-editor');
  if (!container) return [];
  return Array.from(container.querySelectorAll('.dynamic-row'))
    .map((row, idx) => ({
      id: `social-${idx}`,
      label: row.querySelector('[data-social-label]')?.value.trim() || '',
      url: row.querySelector('[data-social-url]')?.value.trim() || '',
    }))
    .filter((item) => item.label || item.url);
}

function renderProjectsTable() {
  const tbody = document.getElementById('projects-tbody');
  const empty = document.getElementById('projects-admin-empty');
  if (!tbody || !empty) return;

  const list = [...(state.data.projects || [])].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  tbody.replaceChildren();
  empty.hidden = list.length > 0;

  list.forEach((proj, index) => {
    const tr = document.createElement('tr');

    const orderTd = document.createElement('td');
    const upBtn = createEl('button', 'btn btn-ghost btn-sm', '↑');
    upBtn.type = 'button';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', async () => {
      const prev = list[index - 1];
      if (!prev) return;
      const previousProjects = state.data.projects;
      const reindexed = list.map((p, i) => ({ ...p, order: i + 1 }));
      const a = { ...reindexed[index], order: index };
      const b = { ...reindexed[index - 1], order: index + 1 };
      state.data.projects = reindexed.map((p) => (p.id === a.id ? a : p.id === b.id ? b : p));
      try {
        await saveCollectionEntry('projects', a, 'projects.json', state.data.projects);
        await saveCollectionEntry('projects', b, 'projects.json', state.data.projects);
        renderAllPanels();
      } catch (err) {
        state.data.projects = previousProjects;
        renderAllPanels();
        showToast(err.message || 'Could not reorder project.', true);
      }
    });

    const downBtn = createEl('button', 'btn btn-ghost btn-sm', '↓');
    downBtn.type = 'button';
    downBtn.disabled = index === list.length - 1;
    downBtn.addEventListener('click', async () => {
      const next = list[index + 1];
      if (!next) return;
      const previousProjects = state.data.projects;
      const reindexed = list.map((p, i) => ({ ...p, order: i + 1 }));
      const a = { ...reindexed[index], order: index + 2 };
      const b = { ...reindexed[index + 1], order: index + 1 };
      state.data.projects = reindexed.map((p) => (p.id === a.id ? a : p.id === b.id ? b : p));
      try {
        await saveCollectionEntry('projects', a, 'projects.json', state.data.projects);
        await saveCollectionEntry('projects', b, 'projects.json', state.data.projects);
        renderAllPanels();
      } catch (err) {
        state.data.projects = previousProjects;
        renderAllPanels();
        showToast(err.message || 'Could not reorder project.', true);
      }
    });
    orderTd.append(upBtn, downBtn);

    const nameTd = document.createElement('td');
    nameTd.append(createEl('strong', '', proj.name || 'Untitled'));
    nameTd.append(createEl('div', 'field-hint', proj.status || 'Completed'));

    const visTd = document.createElement('td');
    const isPub = proj.published !== false;
    const visBtn = createEl('button', 'btn btn-secondary btn-sm', isPub ? 'Published' : 'Draft');
    visBtn.type = 'button';
    visBtn.addEventListener('click', async () => {
      const previousProjects = state.data.projects;
      const updated = { ...proj, published: !isPub };
      state.data.projects = list.map((p) => (p.id === proj.id ? updated : p));
      try {
        await saveCollectionEntry('projects', updated, 'projects.json', state.data.projects);
        renderAllPanels();
        showToast(updated.published ? 'Project published.' : 'Project set to draft.');
      } catch (err) {
        state.data.projects = previousProjects;
        renderAllPanels();
        showToast(err.message || 'Could not update project visibility.', true);
      }
    });
    visTd.appendChild(visBtn);

    const featTd = document.createElement('td');
    const featBtn = createEl('button', 'btn btn-secondary btn-sm', proj.featured ? 'Featured' : 'Standard');
    featBtn.type = 'button';
    featBtn.addEventListener('click', async () => {
      const previousProjects = state.data.projects;
      const updated = { ...proj, featured: !proj.featured };
      state.data.projects = list.map((p) => (p.id === proj.id ? updated : p));
      try {
        await saveCollectionEntry('projects', updated, 'projects.json', state.data.projects);
        renderAllPanels();
      } catch (err) {
        state.data.projects = previousProjects;
        renderAllPanels();
        showToast(err.message || 'Could not update project spotlight.', true);
      }
    });
    featTd.appendChild(featBtn);

    const actTd = document.createElement('td');
    const actBtns = createEl('div', 'table-actions');
    const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openProjectModal(proj));

    const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const ok = await confirmAction(`Delete project "${proj.name}" permanently?`, 'Delete Project');
      if (!ok) return;
      const previousProjects = state.data.projects;
      state.data.projects = list.filter((p) => p.id !== proj.id);
      try {
        await deleteCollectionEntry('projects', proj.id, 'projects.json', state.data.projects);
        renderAllPanels();
        showToast('Project deleted.');
      } catch (err) {
        state.data.projects = previousProjects;
        renderAllPanels();
        showToast(err.message || 'Could not delete project.', true);
      }
    });
    actBtns.append(editBtn, delBtn);
    actTd.appendChild(actBtns);

    tr.append(orderTd, nameTd, visTd, featTd, actTd);
    tbody.appendChild(tr);
  });
}

function renderSkillsPanel() {
  const skillsData = state.data.skills || { categories: [], items: [] };
  const categories = Array.isArray(skillsData.categories) ? skillsData.categories : [];
  const items = [...(Array.isArray(skillsData.items) ? skillsData.items : [])].sort(
    (a, b) => (a.order ?? 999) - (b.order ?? 999)
  );

  const catList = document.getElementById('categories-list');
  if (catList) {
    catList.replaceChildren();
    categories.forEach((cat) => {
      const chip = createEl('span', 'category-chip');
      chip.appendChild(createEl('span', '', cat));
      const rmBtn = createEl('button', '', '×');
      rmBtn.type = 'button';
      rmBtn.addEventListener('click', async () => {
        const previousSkills = state.data.skills;
        const nextData = { ...skillsData, categories: categories.filter((c) => c !== cat) };
        state.data.skills = nextData;
        try {
          await persistSiteDoc('skills', 'skills.json', nextData);
          renderAllPanels();
        } catch (err) {
          state.data.skills = previousSkills;
          renderAllPanels();
          showToast(err.message || 'Could not remove skill category.', true);
        }
      });
      chip.appendChild(rmBtn);
      catList.appendChild(chip);
    });
  }

  const tbody = document.getElementById('skills-tbody');
  const empty = document.getElementById('skills-admin-empty');
  if (!tbody || !empty) return;
  tbody.replaceChildren();
  empty.hidden = items.length > 0;

  items.forEach((skill, idx) => {
    const tr = document.createElement('tr');
    const orderTd = document.createElement('td');
    const upBtn = createEl('button', 'btn btn-ghost btn-sm', '↑');
    upBtn.type = 'button';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', async () => {
      const previousSkills = state.data.skills;
      const next = [...items];
      const [moved] = next.splice(idx, 1);
      next.splice(idx - 1, 0, moved);
      state.data.skills = { ...skillsData, items: next.map((s, i) => ({ ...s, order: i + 1 })) };
      try {
        await persistSiteDoc('skills', 'skills.json', state.data.skills);
        renderAllPanels();
      } catch (err) {
        state.data.skills = previousSkills;
        renderAllPanels();
        showToast(err.message || 'Could not reorder skill.', true);
      }
    });

    const downBtn = createEl('button', 'btn btn-ghost btn-sm', '↓');
    downBtn.type = 'button';
    downBtn.disabled = idx === items.length - 1;
    downBtn.addEventListener('click', async () => {
      const previousSkills = state.data.skills;
      const next = [...items];
      const [moved] = next.splice(idx, 1);
      next.splice(idx + 1, 0, moved);
      state.data.skills = { ...skillsData, items: next.map((s, i) => ({ ...s, order: i + 1 })) };
      try {
        await persistSiteDoc('skills', 'skills.json', state.data.skills);
        renderAllPanels();
      } catch (err) {
        state.data.skills = previousSkills;
        renderAllPanels();
        showToast(err.message || 'Could not reorder skill.', true);
      }
    });
    orderTd.append(upBtn, downBtn);

    const nameTd = createEl('td', '', skill.name);
    const catTd = createEl('td', '', skill.category);
    const profTd = createEl('td', '', `${skill.proficiency ?? 0}%`);

    const actTd = document.createElement('td');
    const actBtns = createEl('div', 'table-actions');
    const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openSkillModal(skill));

    const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const ok = await confirmAction(`Remove skill "${skill.name}"?`);
      if (!ok) return;
      const previousSkills = state.data.skills;
      state.data.skills = { ...skillsData, items: items.filter((s) => s.id !== skill.id) };
      try {
        await persistSiteDoc('skills', 'skills.json', state.data.skills);
        renderAllPanels();
        showToast('Skill removed.');
      } catch (err) {
        state.data.skills = previousSkills;
        renderAllPanels();
        showToast(err.message || 'Could not remove skill.', true);
      }
    });
    actBtns.append(editBtn, delBtn);
    actTd.appendChild(actBtns);

    tr.append(orderTd, nameTd, catTd, profTd, actTd);
    tbody.appendChild(tr);
  });
}

function renderEducationTable() {
  const tbody = document.getElementById('education-tbody');
  const empty = document.getElementById('education-admin-empty');
  if (!tbody || !empty) return;

  const list = [...(state.data.education || [])].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  tbody.replaceChildren();
  empty.hidden = list.length > 0;

  list.forEach((edu) => {
    const tr = document.createElement('tr');
    tr.appendChild(createEl('td', '', edu.qualification));
    tr.appendChild(createEl('td', '', edu.institution));
    tr.appendChild(createEl('td', '', [edu.startYear, edu.endYear].filter(Boolean).join(' – ') || '—'));

    const actTd = document.createElement('td');
    const actBtns = createEl('div', 'table-actions');
    const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openEducationModal(edu));

    const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const ok = await confirmAction(`Remove education "${edu.qualification}"?`);
      if (!ok) return;
      const previousEducation = state.data.education;
      const updated = list.filter((e) => e.id !== edu.id);
      state.data.education = updated;
      try {
        await persistSiteDoc('education', 'education.json', { items: updated }, updated);
        renderAllPanels();
        showToast('Education entry removed.');
      } catch (err) {
        state.data.education = previousEducation;
        renderAllPanels();
        showToast(err.message || 'Could not remove education entry.', true);
      }
    });
    actBtns.append(editBtn, delBtn);
    actTd.appendChild(actBtns);
    tr.appendChild(actTd);
    tbody.appendChild(tr);
  });
}

function renderAchievementsTable() {
  const tbody = document.getElementById('achievements-tbody');
  const empty = document.getElementById('achievements-admin-empty');
  if (!tbody || !empty) return;

  const list = state.data.achievements || [];
  tbody.replaceChildren();
  empty.hidden = list.length > 0;

  list.forEach((item) => {
    const tr = document.createElement('tr');
    tr.appendChild(createEl('td', '', item.title));
    tr.appendChild(createEl('td', '', item.issuer || '—'));
    tr.appendChild(createEl('td', '', item.date || '—'));

    const actTd = document.createElement('td');
    const actBtns = createEl('div', 'table-actions');
    const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openAchievementModal(item));

    const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const ok = await confirmAction(`Remove achievement "${item.title}"?`);
      if (!ok) return;
      const previousAchievements = state.data.achievements;
      const updated = list.filter((a) => a.id !== item.id);
      state.data.achievements = updated;
      try {
        await persistSiteDoc('achievements', 'achievements.json', { items: updated }, updated);
        renderAllPanels();
        showToast('Achievement removed.');
      } catch (err) {
        state.data.achievements = previousAchievements;
        renderAllPanels();
        showToast(err.message || 'Could not remove achievement.', true);
      }
    });
    actBtns.append(editBtn, delBtn);
    actTd.appendChild(actBtns);
    tr.appendChild(actTd);
    tbody.appendChild(tr);
  });
}

function renderExperienceTable() {
  const tbody = document.getElementById('experience-tbody');
  const empty = document.getElementById('experience-admin-empty');
  if (!tbody || !empty) return;

  const list = state.data.experience || [];
  tbody.replaceChildren();
  empty.hidden = list.length > 0;

  list.forEach((exp) => {
    const tr = document.createElement('tr');
    tr.appendChild(createEl('td', '', exp.position));
    tr.appendChild(createEl('td', '', exp.organization));
    tr.appendChild(createEl('td', '', [exp.startDate, exp.endDate || 'Present'].filter(Boolean).join(' – ') || '—'));

    const actTd = document.createElement('td');
    const actBtns = createEl('div', 'table-actions');
    const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openExperienceModal(exp));

    const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const ok = await confirmAction(`Remove experience "${exp.position}"?`);
      if (!ok) return;
      const previousExperience = state.data.experience;
      const updated = list.filter((x) => x.id !== exp.id);
      state.data.experience = updated;
      try {
        await persistSiteDoc('experience', 'experience.json', { items: updated }, updated);
        renderAllPanels();
        showToast('Experience removed.');
      } catch (err) {
        state.data.experience = previousExperience;
        renderAllPanels();
        showToast(err.message || 'Could not remove experience.', true);
      }
    });
    actBtns.append(editBtn, delBtn);
    actTd.appendChild(actBtns);
    tr.appendChild(actTd);
    tbody.appendChild(tr);
  });
}

function renderSettingsForm() {
  const s = state.data.settings || {};
  document.getElementById('set-title').value = s.siteTitle || '';
  document.getElementById('set-theme').value = s.defaultTheme || 'dark';
  document.getElementById('set-desc').value = s.seoDescription || '';
  document.getElementById('set-favicon').value = s.favicon || './favicon.svg';
  document.getElementById('set-footer').value = s.footerText || '';

  const vis = s.sectionVisibility || {};
  const keys = [
    'about',
    'skills',
    'projects',
    'education',
    'achievements',
    'experience',
    'memories',
    'journal',
    'digitalPresence',
    'contact',
  ];
  const form = document.getElementById('settings-form');
  keys.forEach((k) => {
    const box = form?.querySelector(`input[name="vis_${k}"]`);
    if (box) box.checked = vis[k] !== false;
  });
}

function renderContactSettingsPanel() {
  const settings = state.data.settings || {};
  const profile = state.data.profile || {};
  const contact = settings.contact || {};

  document.getElementById('cset-enabled').checked = contact.enabled !== false;
  document.getElementById('cset-endpoint').value = contact.formspreeEndpoint || FORMSPREE_CONFIG.endpoint;
  document.getElementById('cset-email').value = profile.email || '';
  document.getElementById('cset-success').value = contact.successMessage || FORMSPREE_CONFIG.defaultSuccessMessage;
  document.getElementById('cset-error').value = contact.errorMessage || FORMSPREE_CONFIG.defaultErrorMessage;

  renderContactPreview();
}

function renderContactPreview() {
  const box = document.getElementById('contact-preview-box');
  if (!box) return;

  const enabled = document.getElementById('cset-enabled')?.checked ?? true;
  const endpoint = document.getElementById('cset-endpoint')?.value.trim() || '';
  const email = document.getElementById('cset-email')?.value.trim() || '[YOUR EMAIL]';
  const successMsg = document.getElementById('cset-success')?.value.trim() || FORMSPREE_CONFIG.defaultSuccessMessage;
  const errorMsg = document.getElementById('cset-error')?.value.trim() || FORMSPREE_CONFIG.defaultErrorMessage;

  box.replaceChildren();
  box.appendChild(
    createEl(
      'p',
      'field-hint',
      `${email} · ${isValidFormspreeEndpoint(endpoint) ? 'Formspree endpoint active' : 'Using default endpoint'}`
    )
  );

  if (!enabled) {
    box.appendChild(createEl('p', 'status-label is-draft', 'Form submissions paused publicly.'));
    return;
  }

  if (contactPreviewState === 'success') {
    box.appendChild(createEl('p', 'status-label is-published', successMsg));
  } else if (contactPreviewState === 'error') {
    box.appendChild(createEl('p', 'status-label is-draft', errorMsg));
  } else {
    box.appendChild(createEl('p', 'field-hint', 'Ready to accept Formspree submissions.'));
  }
}

function renderBackupPanel() {
  const validation = buildValidatedPublicBackup(state.data, {
    loadedCollections: state.loadedCollections,
  });
  state.lastBackupValidation = validation;

  const validEl = document.getElementById('backup-stat-valid');
  const pubEl = document.getElementById('backup-stat-published');
  const exclEl = document.getElementById('backup-stat-excluded');
  const schemaEl = document.getElementById('backup-stat-schema');
  const msgBox = document.getElementById('backup-validation-messages');
  const zipBtn = document.getElementById('download-complete-zip-btn');
  const tbody = document.getElementById('backup-files-tbody');

  if (validEl) {
    validEl.textContent = validation.valid ? 'Ready (Validated)' : 'Blocked — Fix Issues';
  }
  if (pubEl && validation.summary) {
    pubEl.textContent = String(validation.summary.totalPublishedRecords);
  }
  if (exclEl && validation.summary) {
    exclEl.textContent = String(validation.summary.excludedDraftsTotal);
  }
  if (schemaEl && validation.summary) {
    schemaEl.textContent = `v${BACKUP_SCHEMA_VERSION} · ${validation.summary.totalFiles} JSON + manifest`;
  }
  if (zipBtn) {
    zipBtn.disabled = !validation.valid;
  }

  if (msgBox) {
    msgBox.replaceChildren();
    if (validation.errors.length > 0) {
      msgBox.hidden = false;
      msgBox.className = 'backup-alert is-error';
      msgBox.appendChild(createEl('strong', '', 'Export blocked until resolved:'));
      const ul = createEl('ul', 'backup-alert-list');
      validation.errors.forEach((err) => ul.appendChild(createEl('li', '', err)));
      msgBox.appendChild(ul);
    } else if (validation.warnings.length > 0) {
      msgBox.hidden = false;
      msgBox.className = 'backup-alert is-warning';
      msgBox.appendChild(createEl('strong', '', 'Pre-export notices:'));
      const ul = createEl('ul', 'backup-alert-list');
      validation.warnings.forEach((w) => ul.appendChild(createEl('li', '', w)));
      msgBox.appendChild(ul);
    } else {
      msgBox.hidden = false;
      msgBox.className = 'backup-alert is-ok';
      msgBox.textContent =
        'All Firestore collections loaded and validated. Zero private collections, drafts, or secrets detected.';
    }
  }

  if (tbody) {
    tbody.replaceChildren();
    validation.files.forEach((file) => {
      const tr = document.createElement('tr');

      const nameTd = document.createElement('td');
      nameTd.appendChild(createEl('strong', '', file.label));
      nameTd.appendChild(
        createEl('div', 'field-hint', `${file.filename} · ${Math.max(1, Math.round(file.bytes / 1024))} KB`)
      );

      const pathTd = document.createElement('td');
      pathTd.appendChild(createEl('code', 'mono-meta', file.repoPath));

      const countTd = createEl('td', '', String(file.recordCount));

      const actTd = document.createElement('td');
      const dlBtn = createEl('button', 'btn btn-secondary btn-sm', 'Download JSON');
      dlBtn.type = 'button';
      dlBtn.disabled = !validation.valid;
      dlBtn.addEventListener('click', () => {
        const fresh = buildValidatedPublicBackup(state.data, {
          loadedCollections: state.loadedCollections,
        });
        if (!fresh.valid) {
          renderBackupPanel();
          showToast(fresh.errors[0] || 'Export blocked by validation.', true);
          return;
        }
        const match = fresh.files.find((f) => f.key === file.key);
        if (!match) return;
        downloadTextFile(match.filename, match.jsonText, 'application/json');
        logAdminAuditEvent('backup_file_exported', `Exported ${match.filename}`).catch(() => {});
        showToast(`Downloaded ${match.filename} (published public data only).`);
      });
      actTd.appendChild(dlBtn);

      tr.append(nameTd, pathTd, countTd, actTd);
      tbody.appendChild(tr);
    });
  }
}

function renderSecurityPanel() {
  const sec = state.security;
  if (!sec) return;

  const methodEl = document.getElementById('sec-auth-method');
  if (methodEl) methodEl.textContent = sec.authMethod || 'Firebase Authentication (Email + Password) & Firestore Rules';

  const allowEl = document.getElementById('sec-allowlist-source');
  if (allowEl) allowEl.textContent = sec.allowlistMode || 'UID-Based Firestore Rules';

  const emailEl = document.getElementById('sec-admin-email');
  if (emailEl) emailEl.textContent = sec.adminEmail || state.adminSession?.email || '—';

  const uidEl = document.getElementById('sec-admin-uid');
  if (uidEl) uidEl.textContent = sec.adminUid || state.adminSession?.uid || '—';

  const storageEl = document.getElementById('sec-storage-mode');
  if (storageEl) storageEl.textContent = sec.storageMode || 'Firebase Firestore Primary (Spark Plan)';

  const backupEl = document.getElementById('sec-backup-workflow');
  if (backupEl) backupEl.textContent = sec.backupWorkflow || 'Manual Public JSON / ZIP Export → GitHub data/';

  const evtBody = document.getElementById('security-events-tbody');
  if (evtBody) {
    evtBody.replaceChildren();
    (sec.events || []).forEach((evt) => {
      const tr = document.createElement('tr');
      tr.appendChild(createEl('td', '', new Date(evt.timestamp).toLocaleTimeString()));
      tr.appendChild(createEl('td', '', evt.type));
      const outTd = createEl('td', '', evt.outcome);
      outTd.className = evt.outcome === 'allowed' ? 'status-label is-published' : 'status-label is-draft';
      tr.appendChild(outTd);
      tr.appendChild(createEl('td', '', evt.detail));
      evtBody.appendChild(tr);
    });
  }
}

function renderAllPanels() {
  renderOverview();
  renderProfileForm();
  renderProjectsTable();
  renderSkillsPanel();
  renderEducationTable();
  renderAchievementsTable();
  renderExperienceTable();
  memoryManager?.renderTable();
  journalManager?.renderTable();
  digitalPresenceManager?.renderTable();
  renderContactSettingsPanel();
  renderSettingsForm();
  renderBackupPanel();
  renderSecurityPanel();
}

function openCrudModal(title, fieldsBuilder, onSubmit) {
  const modal = document.getElementById('crud-modal');
  const titleEl = document.getElementById('crud-modal-title');
  const form = document.getElementById('crud-modal-form');
  if (!modal || !titleEl || !form) return;

  titleEl.textContent = title;
  form.replaceChildren();
  fieldsBuilder(form);

  const footer = createEl('div', 'table-actions');
  const cancelBtn = createEl('button', 'btn btn-secondary', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => {
    modal.hidden = true;
  });

  const submitBtn = createEl('button', 'btn btn-primary', 'Save');
  submitBtn.type = 'submit';
  footer.append(cancelBtn, submitBtn);
  form.appendChild(footer);

  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await onSubmit(new FormData(form), form);
      modal.hidden = true;
    } catch (err) {
      showToast(err.message || 'Save failed.', true);
    }
  };

  modal.hidden = false;
}

function addFormField(container, { label, name, type = 'text', value = '', required = false, placeholder = '', min, max }) {
  const row = createEl('div', 'form-row');
  const lbl = createEl('label', 'form-label', label);
  lbl.htmlFor = `field-${name}`;
  row.appendChild(lbl);

  let input;
  if (type === 'textarea') {
    input = createEl('textarea', 'form-textarea');
    input.rows = 3;
  } else {
    input = createEl('input', 'form-input');
    input.type = type;
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
  }
  input.id = `field-${name}`;
  input.name = name;
  input.value = value ?? '';
  input.required = required;
  if (placeholder) input.placeholder = placeholder;
  row.appendChild(input);
  container.appendChild(row);
  return input;
}

function attachModalImageControls(form, imgInput, { hintText = '' } = {}) {
  const preview = createEl('img', 'modal-img-preview');
  preview.alt = 'Image preview';
  preview.referrerPolicy = 'no-referrer';
  let lastValidSrc = '';

  const statusNote = createEl('p', 'upload-status-text', '');
  statusNote.hidden = true;

  const syncPreview = (val) => {
    const check = validateImageReference(val, { allowEmpty: true });
    if (check.valid && check.normalized) {
      const resolved = resolveAssetUrl(check.normalized, '..');
      preview.src = resolved;
      preview.hidden = false;
      lastValidSrc = resolved;
    } else if (!val.trim()) {
      preview.removeAttribute('src');
      preview.hidden = true;
      lastValidSrc = '';
    }
  };
  syncPreview(imgInput.value || '');

  imgInput.addEventListener('input', () => {
    statusNote.hidden = true;
    syncPreview(imgInput.value);
  });

  const actionRow = createEl('div', 'table-actions');
  const validateBtn = createEl('button', 'btn btn-secondary btn-sm', 'Validate & Preview');
  validateBtn.type = 'button';
  validateBtn.addEventListener('click', async () => {
    const raw = imgInput.value.trim();
    if (!raw) {
      statusNote.hidden = false;
      statusNote.className = 'upload-status-text is-error';
      statusNote.textContent = 'Enter an https:// image URL or ./assets/images/... path first.';
      return;
    }
    validateBtn.disabled = true;
    validateBtn.textContent = 'Checking...';
    try {
      const probe = await probeImageLoadable(raw, { rootPrefix: '..' });
      if (probe.ok) {
        imgInput.value = probe.normalized;
        preview.src = probe.resolvedSrc;
        preview.hidden = false;
        lastValidSrc = probe.resolvedSrc;
        statusNote.hidden = false;
        statusNote.className = 'upload-status-text is-success';
        statusNote.textContent =
          probe.width && probe.height
            ? `Verified (${probe.width}×${probe.height}).`
            : 'Image reference verified.';
      } else {
        if (lastValidSrc) {
          preview.src = lastValidSrc;
          preview.hidden = false;
        }
        statusNote.hidden = false;
        statusNote.className = 'upload-status-text is-error';
        statusNote.textContent = `${probe.error} Existing preview preserved.`;
      }
    } finally {
      validateBtn.disabled = false;
      validateBtn.textContent = 'Validate & Preview';
    }
  });

  const removeBtn = createEl('button', 'btn btn-ghost btn-sm', 'Remove Image');
  removeBtn.type = 'button';
  removeBtn.addEventListener('click', () => {
    imgInput.value = '';
    lastValidSrc = '';
    preview.removeAttribute('src');
    preview.hidden = true;
    statusNote.hidden = false;
    statusNote.className = 'upload-status-text';
    statusNote.textContent = 'Image reference cleared.';
  });

  actionRow.append(validateBtn, removeBtn);
  form.append(actionRow);
  if (hintText) form.append(createEl('p', 'field-hint', hintText));
  form.append(statusNote, preview);
}

function openProjectModal(existing = null) {
  const list = [...(state.data.projects || [])];
  openCrudModal(
    existing ? 'Edit Project' : 'Add Project',
    (form) => {
      addFormField(form, { label: 'Project Name', name: 'name', value: existing?.name, required: true });
      addFormField(form, { label: 'Description', name: 'description', type: 'textarea', value: existing?.description, required: true });
      addFormField(form, { label: 'Technologies (comma-separated)', name: 'technologies', value: (existing?.technologies || []).join(', ') });
      addFormField(form, { label: 'Live Demo URL', name: 'liveUrl', type: 'url', value: existing?.liveUrl });

      const statusRow = createEl('div', 'form-row');
      statusRow.appendChild(createEl('label', 'form-label', 'Project Status'));
      const sel = createEl('select', 'form-input');
      sel.name = 'status';
      ['Completed', 'In Progress', 'Planned', 'Archived'].forEach((opt) => {
        const o = createEl('option', '', opt);
        o.value = opt;
        o.selected = (existing?.status || 'Completed') === opt;
        sel.appendChild(o);
      });
      statusRow.appendChild(sel);
      form.appendChild(statusRow);

      const imgInput = addFormField(form, {
        label: 'Project Cover Image (HTTPS URL or GitHub Repo Path)',
        name: 'image',
        value: existing?.image || './assets/images/cyber-project.jpg',
        placeholder: 'https://... or ./assets/images/cyber-project.jpg',
      });
      attachModalImageControls(form, imgInput, {
        hintText: 'Paste a direct https:// image URL or upload the image to assets/images/ in GitHub and enter ./assets/images/your-file.jpg.',
      });

      const pubLabel = createEl('label', 'checkbox-row');
      const pubCheck = document.createElement('input');
      pubCheck.type = 'checkbox';
      pubCheck.name = 'published';
      pubCheck.checked = existing ? existing.published !== false : true;
      pubLabel.append(pubCheck, document.createTextNode('Published on public portfolio'));
      form.appendChild(pubLabel);

      const featLabel = createEl('label', 'checkbox-row');
      const featCheck = document.createElement('input');
      featCheck.type = 'checkbox';
      featCheck.name = 'featured';
      featCheck.checked = Boolean(existing?.featured);
      featLabel.append(featCheck, document.createTextNode('Feature in homepage spotlight'));
      form.appendChild(featLabel);
    },
    async (fd) => {
      const imgCheck = validateImageReference(String(fd.get('image') || '').trim(), { allowEmpty: true });
      if (!imgCheck.valid) {
        throw new Error(imgCheck.error);
      }
      const entry = {
        id: existing?.id || `proj-${Date.now().toString(36)}`,
        name: String(fd.get('name') || '').trim(),
        description: String(fd.get('description') || '').trim(),
        technologies: String(fd.get('technologies') || '').split(',').map((t) => t.trim()).filter(Boolean),
        liveUrl: String(fd.get('liveUrl') || '').trim(),
        status: String(fd.get('status') || 'Completed'),
        image: imgCheck.normalized,
        featured: fd.get('featured') === 'on',
        published: fd.get('published') === 'on',
        order: existing?.order || list.length + 1,
      };
      const updatedList = existing ? list.map((p) => (p.id === existing.id ? entry : p)) : [...list, entry];
      state.data.projects = updatedList;
      await saveCollectionEntry('projects', entry, 'projects.json', updatedList);
      renderAllPanels();
      showToast('Project saved.');
    }
  );
}

function openSkillModal(existing = null) {
  const skillsData = state.data.skills || { categories: [], items: [] };
  const categories =
    Array.isArray(skillsData.categories) && skillsData.categories.length > 0
      ? skillsData.categories
      : ['Programming Languages', 'Technologies & Tools', 'Technical Skills'];
  const items = Array.isArray(skillsData.items) ? skillsData.items : [];

  openCrudModal(
    existing ? 'Edit Skill' : 'Add Skill',
    (form) => {
      addFormField(form, { label: 'Skill Name', name: 'name', value: existing?.name, required: true });
      const catRow = createEl('div', 'form-row');
      catRow.appendChild(createEl('label', 'form-label', 'Category'));
      const sel = createEl('select', 'form-input');
      sel.name = 'category';
      categories.forEach((cat) => {
        const o = createEl('option', '', cat);
        o.value = cat;
        o.selected = (existing?.category || categories[0]) === cat;
        sel.appendChild(o);
      });
      catRow.appendChild(sel);
      form.appendChild(catRow);
      addFormField(form, { label: 'Level (0-100)', name: 'proficiency', type: 'number', value: existing?.proficiency ?? 75, min: 0, max: 100, required: true });
    },
    async (fd) => {
      const entry = {
        id: existing?.id || `skill-${Date.now().toString(36)}`,
        name: String(fd.get('name') || '').trim(),
        category: String(fd.get('category') || categories[0]),
        proficiency: Math.max(0, Math.min(100, Number(fd.get('proficiency') || 0))),
        order: existing?.order || items.length + 1,
      };
      const updatedItems = existing ? items.map((s) => (s.id === existing.id ? entry : s)) : [...items, entry];
      state.data.skills = { ...skillsData, items: updatedItems };
      await persistSiteDoc('skills', 'skills.json', state.data.skills);
      renderAllPanels();
      showToast('Skill saved.');
    }
  );
}

function openEducationModal(existing = null) {
  const list = [...(state.data.education || [])];
  openCrudModal(
    existing ? 'Edit Education' : 'Add Education',
    (form) => {
      addFormField(form, { label: 'Institution', name: 'institution', value: existing?.institution, required: true });
      addFormField(form, { label: 'Qualification', name: 'qualification', value: existing?.qualification, required: true });
      addFormField(form, { label: 'Specialization', name: 'specialization', value: existing?.specialization });
      addFormField(form, { label: 'Start Year', name: 'startYear', value: existing?.startYear });
      addFormField(form, { label: 'End Year', name: 'endYear', value: existing?.endYear });
      addFormField(form, { label: 'Location', name: 'location', value: existing?.location });
      addFormField(form, { label: 'Details', name: 'details', type: 'textarea', value: existing?.details });
    },
    async (fd) => {
      const entry = {
        id: existing?.id || `edu-${Date.now().toString(36)}`,
        institution: String(fd.get('institution') || '').trim(),
        qualification: String(fd.get('qualification') || '').trim(),
        specialization: String(fd.get('specialization') || '').trim(),
        startYear: String(fd.get('startYear') || '').trim(),
        endYear: String(fd.get('endYear') || '').trim(),
        location: String(fd.get('location') || '').trim(),
        details: String(fd.get('details') || '').trim(),
        order: existing?.order || list.length + 1,
      };
      const updated = existing ? list.map((e) => (e.id === existing.id ? entry : e)) : [...list, entry];
      state.data.education = updated;
      await persistSiteDoc('education', 'education.json', { items: updated }, updated);
      renderAllPanels();
      showToast('Education saved.');
    }
  );
}

function openAchievementModal(existing = null) {
  const list = [...(state.data.achievements || [])];
  openCrudModal(
    existing ? 'Edit Achievement' : 'Add Achievement',
    (form) => {
      addFormField(form, { label: 'Title', name: 'title', value: existing?.title, required: true });
      addFormField(form, { label: 'Issuer', name: 'issuer', value: existing?.issuer, required: true });
      addFormField(form, { label: 'Date', name: 'date', value: existing?.date });
      addFormField(form, { label: 'Description', name: 'description', type: 'textarea', value: existing?.description });
      const certIn = addFormField(form, {
        label: 'Certificate Image / Link (HTTPS URL or Repo Path)',
        name: 'certificateUrl',
        value: existing?.certificateUrl,
        placeholder: 'https://... or ./assets/images/certificate.jpg',
      });
      attachModalImageControls(form, certIn, {
        hintText: 'Optional. Paste a verified https:// certificate link or an image path inside ./assets/images/.',
      });
    },
    async (fd) => {
      const rawCert = String(fd.get('certificateUrl') || '').trim();
      const certCheck = validateImageReference(rawCert, { allowEmpty: true });
      if (!certCheck.valid) {
        throw new Error(certCheck.error);
      }
      const entry = {
        id: existing?.id || `ach-${Date.now().toString(36)}`,
        title: String(fd.get('title') || '').trim(),
        issuer: String(fd.get('issuer') || '').trim(),
        date: String(fd.get('date') || '').trim(),
        description: String(fd.get('description') || '').trim(),
        certificateUrl: certCheck.normalized,
      };
      const updated = existing ? list.map((a) => (a.id === existing.id ? entry : a)) : [...list, entry];
      state.data.achievements = updated;
      await persistSiteDoc('achievements', 'achievements.json', { items: updated }, updated);
      renderAllPanels();
      showToast('Achievement saved.');
    }
  );
}

function openExperienceModal(existing = null) {
  const list = [...(state.data.experience || [])];
  openCrudModal(
    existing ? 'Edit Experience' : 'Add Experience',
    (form) => {
      addFormField(form, { label: 'Position / Role', name: 'position', value: existing?.position, required: true });
      addFormField(form, { label: 'Organization', name: 'organization', value: existing?.organization, required: true });
      addFormField(form, { label: 'Start Date', name: 'startDate', value: existing?.startDate, required: true });
      addFormField(form, { label: 'End Date', name: 'endDate', value: existing?.endDate });
      addFormField(form, { label: 'Description', name: 'description', type: 'textarea', value: existing?.description });
    },
    async (fd) => {
      const entry = {
        id: existing?.id || `exp-${Date.now().toString(36)}`,
        position: String(fd.get('position') || '').trim(),
        organization: String(fd.get('organization') || '').trim(),
        startDate: String(fd.get('startDate') || '').trim(),
        endDate: String(fd.get('endDate') || '').trim(),
        description: String(fd.get('description') || '').trim(),
      };
      const updated = existing ? list.map((x) => (x.id === existing.id ? entry : x)) : [...list, entry];
      state.data.experience = updated;
      await persistSiteDoc('experience', 'experience.json', { items: updated }, updated);
      renderAllPanels();
      showToast('Experience saved.');
    }
  );
}

function openJournalPreviewModal(entry) {
  const modal = document.getElementById('journal-preview-modal');
  const titleEl = document.getElementById('journal-preview-title');
  const metaEl = document.getElementById('journal-preview-meta');
  const bodyEl = document.getElementById('journal-preview-body');
  if (!modal || !titleEl || !metaEl || !bodyEl) return;

  metaEl.textContent = `${entry.category || 'Articles'} · ${entry.readingTime || ''} · ${entry.status.toUpperCase()}`;
  titleEl.textContent = entry.title;
  bodyEl.replaceChildren();
  renderArticleContentInto(bodyEl, entry.content);
  modal.hidden = false;
}

function bindEvents() {
  // Show / Hide password toggle controls
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(reveal));
      btn.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
      btn.textContent = reveal ? 'Hide' : 'Show';
    });
  });

  // Primary Email + Password Sign-In (Firebase Authentication)
  document.getElementById('auth-login-panel')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email-input')?.value.trim() || '';
    const password = document.getElementById('login-password-input')?.value || '';

    if (!email || !password) {
      setAuthStatus('Enter both your email address and password.', 'error');
      return;
    }

    const btn = document.getElementById('login-submit-btn');
    if (btn) btn.disabled = true;
    setAuthStatus('Signing in with Firebase Authentication...', 'loading');
    try {
      const user = await signInWithEmailAndPassword(email, password);
      await verifyUserAndOpenDashboard(user);
    } catch (err) {
      setAuthStatus(err.message || 'Sign-in failed.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Forgot Password Navigation & Submission (Firebase sendPasswordResetEmail)
  document.getElementById('open-forgot-password-btn')?.addEventListener('click', () => {
    const loginEmail = document.getElementById('login-email-input')?.value.trim() || '';
    const forgotEmail = document.getElementById('forgot-email-input');
    if (forgotEmail && loginEmail) forgotEmail.value = loginEmail;
    showAuthGate('', 'info', { view: 'forgot' });
  });

  document.getElementById('back-to-login-from-forgot-btn')?.addEventListener('click', () => {
    showAuthGate('', 'info', { view: 'login' });
  });

  document.getElementById('auth-forgot-panel')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('forgot-email-input')?.value.trim() || '';
    if (!email) {
      setAuthStatus('Enter your administrator email address.', 'error');
      return;
    }

    const btn = document.getElementById('forgot-submit-btn');
    if (btn) btn.disabled = true;
    setAuthStatus('Sending Firebase password reset email...', 'loading');
    try {
      const res = await requestPasswordReset(email);
      setAuthStatus(
        res?.message ||
          'If an administrator account exists for that email, Firebase has sent a reset link.',
        'success'
      );
    } catch (err) {
      setAuthStatus(err.message || 'Could not process password reset request.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('config-retry-btn')?.addEventListener('click', () => {
    initializeAuthFlow();
  });

  document.getElementById('backend-retry-btn')?.addEventListener('click', () => {
    if (state.currentFirebaseUser) {
      verifyUserAndOpenDashboard(state.currentFirebaseUser);
    } else {
      initializeAuthFlow();
    }
  });

  // Email Verification Actions (for newly created Firebase Email/Password accounts)
  document.getElementById('send-verification-email-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('send-verification-email-btn');
    if (btn) btn.disabled = true;
    setAuthStatus('Sending verification link via Firebase Authentication...', 'loading');
    try {
      await sendVerificationEmailForCurrentUser();
      setAuthStatus(
        'Verification email sent. Open the link in your inbox, then tap "I Verified My Email — Continue".',
        'success'
      );
    } catch (err) {
      setAuthStatus(err.message || 'Could not send verification email.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('check-verification-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('check-verification-btn');
    if (btn) btn.disabled = true;
    setAuthStatus('Checking email verification status...', 'loading');
    try {
      const refreshedUser = await reloadCurrentAdminUser();
      if (!refreshedUser) {
        showAuthGate('Session ended. Sign in again.', 'error', { view: 'login' });
        return;
      }
      await verifyUserAndOpenDashboard(refreshedUser);
    } catch (err) {
      setAuthStatus(err.message || 'Could not refresh verification status.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('copy-unauthorized-uid-btn')?.addEventListener('click', async () => {
    const uid = state.currentFirebaseUser?.uid || '';
    if (!uid) return;
    try {
      await navigator.clipboard.writeText(uid);
      setAuthStatus('Firebase UID copied to clipboard.', 'success');
    } catch {
      setAuthStatus(`Copy your Firebase UID manually: ${uid}`, 'info');
    }
  });

  document.getElementById('unauthorized-retry-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('unauthorized-retry-btn');
    if (btn) btn.disabled = true;
    try {
      const refreshedUser = await reloadCurrentAdminUser();
      if (!refreshedUser) {
        showAuthGate('Session ended. Sign in again.', 'error', { view: 'login' });
        return;
      }
      await verifyUserAndOpenDashboard(refreshedUser);
    } catch (err) {
      setAuthStatus(err?.message || 'Could not recheck authorization.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Logout triggers (Dashboard + Verify / Unauthorized / Backend Error Gates)
  const handleLogout = async () => {
    activeAuthVerificationSeq += 1;
    await logoutAdmin();
    state.currentFirebaseUser = null;
    showAuthGate('You have been securely signed out.', 'info', { view: 'login' });
  };
  document.getElementById('logout-btn')?.addEventListener('click', handleLogout);
  document.getElementById('topbar-logout-btn')?.addEventListener('click', handleLogout);
  document.getElementById('verify-email-signout-btn')?.addEventListener('click', handleLogout);
  document.getElementById('unauthorized-signout-btn')?.addEventListener('click', handleLogout);
  document.getElementById('backend-signout-btn')?.addEventListener('click', handleLogout);

  // Section 11: Change Password inside Dashboard (Firebase EmailAuthProvider reauth + updatePassword)
  document.getElementById('change-password-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = document.getElementById('change-current-password')?.value || '';
    const newPassword = document.getElementById('change-new-password')?.value || '';
    const confirmPassword = document.getElementById('change-confirm-password')?.value || '';

    if (!currentPassword || !newPassword) {
      showToast('Enter your current and new passwords.', true);
      return;
    }
    if (newPassword.length < 10) {
      showToast('New password must be at least 10 characters long.', true);
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast('New passwords do not match.', true);
      return;
    }

    const btn = document.getElementById('change-password-btn');
    if (btn) btn.disabled = true;
    try {
      await changeAdminPassword(currentPassword, newPassword);
      document.getElementById('change-password-form')?.reset();
      showToast('Administrator Firebase password updated.');
    } catch (err) {
      showToast(err.message || 'Could not update password.', true);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Navigation
  document.querySelectorAll('.sidebar-link[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });
  document.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-jump')));
  });
  document.querySelectorAll('[data-profile-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => switchProfileSubtab(btn.getAttribute('data-profile-subtab')));
  });
  document.querySelectorAll('[data-settings-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsSubtab(btn.getAttribute('data-settings-subtab')));
  });
  document.getElementById('open-backup-subtab-btn')?.addEventListener('click', () => {
    switchSettingsSubtab('backup');
  });

  const sidebar = document.getElementById('admin-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  document.getElementById('sidebar-open-btn')?.addEventListener('click', () => {
    sidebar?.classList.add('is-open');
    if (backdrop) backdrop.hidden = false;
  });
  const closeSidebar = () => {
    sidebar?.classList.remove('is-open');
    if (backdrop) backdrop.hidden = true;
  };
  document.getElementById('sidebar-close-btn')?.addEventListener('click', closeSidebar);
  backdrop?.addEventListener('click', closeSidebar);

  document.getElementById('admin-theme-toggle')?.addEventListener('click', () => {
    const isLight = document.documentElement.classList.toggle('light');
    try {
      localStorage.setItem('portfolio_theme', isLight ? 'light' : 'dark');
    } catch {}
  });

  document.getElementById('refresh-all-btn')?.addEventListener('click', () => loadAllWorkspaceData());
  document.getElementById('overview-refresh-btn')?.addEventListener('click', () => loadAllWorkspaceData());
  document.getElementById('refresh-security-btn')?.addEventListener('click', () => refreshSecurityPanel());

  // Modals close
  document.getElementById('crud-modal-close')?.addEventListener('click', () => {
    document.getElementById('crud-modal').hidden = true;
  });
  document.getElementById('crud-modal-backdrop')?.addEventListener('click', () => {
    document.getElementById('crud-modal').hidden = true;
  });
  document.getElementById('journal-preview-close')?.addEventListener('click', () => {
    document.getElementById('journal-preview-modal').hidden = true;
  });
  document.getElementById('journal-preview-backdrop')?.addEventListener('click', () => {
    document.getElementById('journal-preview-modal').hidden = true;
  });

  // Option A Profile Image Manager (HTTPS URL or GitHub Repo Path + Validate & Preview + Local Preview Only)
  const validateBtn = document.getElementById('profile-photo-validate-btn');
  validateBtn?.addEventListener('click', async () => {
    const urlInput = document.getElementById('profile-photo-url');
    const previewImg = document.getElementById('profile-photo-preview');
    const raw = urlInput?.value.trim() || '';

    if (!raw) {
      setProfileImageStatus(
        'Enter an HTTPS image URL or a ./assets/images/... repository path first.',
        'error'
      );
      return;
    }

    validateBtn.disabled = true;
    validateBtn.textContent = 'Checking...';
    setProfileImageStatus('Validating and loading image preview...', 'info');

    try {
      const probe = await probeImageLoadable(raw, { rootPrefix: '..' });
      if (probe.ok) {
        if (urlInput) urlInput.value = probe.normalized;
        if (previewImg) previewImg.src = probe.resolvedSrc;
        lastValidProfilePreviewSrc = probe.resolvedSrc;
        setProfileImageStatus(
          probe.width && probe.height
            ? `Image verified (${probe.width}×${probe.height}). Tap "Save Profile" to publish to Firestore.`
            : 'Image verified. Tap "Save Profile" to publish to Firestore.',
          'success'
        );
        showToast('Profile image verified.');
      } else {
        // Preserve existing working preview when validation fails
        if (previewImg && lastValidProfilePreviewSrc) {
          previewImg.src = lastValidProfilePreviewSrc;
        }
        setProfileImageStatus(`${probe.error} Existing profile image preserved.`, 'error');
        showToast(probe.error || 'Could not load profile image.', true);
      }
    } finally {
      validateBtn.disabled = false;
      validateBtn.textContent = 'Validate & Preview';
    }
  });

  document.getElementById('profile-photo-remove-btn')?.addEventListener('click', () => {
    const urlInput = document.getElementById('profile-photo-url');
    const previewImg = document.getElementById('profile-photo-preview');
    if (urlInput) urlInput.value = '';
    const fallback = '../assets/images/cyber-portrait.jpg';
    if (previewImg) previewImg.src = fallback;
    lastValidProfilePreviewSrc = fallback;
    setProfileImageStatus('Custom photo cleared. Default portrait will be used when saved.');
  });

  document.getElementById('profile-photo-local-preview-btn')?.addEventListener('click', () => {
    document.getElementById('profile-photo-file')?.click();
  });

  document.getElementById('profile-photo-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setProfileImageStatus('Local preview supports JPEG, PNG, or WebP images only.', 'error');
      return;
    }
    const previewImg = document.getElementById('profile-photo-preview');
    if (activeLocalPreviewBlobUrl) {
      URL.revokeObjectURL(activeLocalPreviewBlobUrl);
    }
    activeLocalPreviewBlobUrl = URL.createObjectURL(file);
    if (previewImg) previewImg.src = activeLocalPreviewBlobUrl;
    setProfileImageStatus(
      `Local preview only ("${file.name}"). Not uploaded — upload this file to GitHub assets/images/ and paste its ./assets/images/... path (or an https:// URL) before saving.`,
      'info'
    );
  });

  document.getElementById('profile-photo-url')?.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    const preview = document.getElementById('profile-photo-preview');
    setProfileImageStatus('');
    const check = validateImageReference(val, { allowEmpty: true });
    if (preview && check.valid && check.normalized) {
      preview.src = resolveAssetUrl(check.normalized, '..');
    }
  });

  document.getElementById('add-social-btn')?.addEventListener('click', () => {
    const current = collectSocialEditor();
    current.push({ id: `social-${Date.now()}`, label: '', url: '' });
    renderSocialEditor(current);
  });

  document.getElementById('profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const rawPhoto = document.getElementById('profile-photo-url').value.trim();
      const photoCheck = validateImageReference(rawPhoto, { allowEmpty: true });
      if (!photoCheck.valid) {
        setProfileImageStatus(`${photoCheck.error} Previous profile photo preserved.`, 'error');
        showToast(photoCheck.error, true);
        return;
      }
      const updated = {
        ...(state.data.profile || {}),
        name: document.getElementById('prof-name').value.trim(),
        title: document.getElementById('prof-title').value.trim(),
        location: document.getElementById('prof-location').value.trim(),
        email: document.getElementById('prof-email').value.trim(),
        headline: document.getElementById('prof-headline').value.trim(),
        shortIntro: document.getElementById('prof-intro').value.trim(),
        bio: document.getElementById('prof-bio').value.trim(),
        interests: document.getElementById('prof-interests').value.split(',').map((i) => i.trim()).filter(Boolean),
        photo: photoCheck.normalized || './assets/images/cyber-portrait.jpg',
        socialLinks: collectSocialEditor(),
        updatedAt: new Date().toISOString(),
      };
      state.data.profile = updated;
      await persistSiteDoc('profile', 'profile.json', updated);
      renderAllPanels();
      showToast('Profile saved to Firestore.');
    } catch (err) {
      showToast(err.message || 'Could not save profile.', true);
    }
  });

  // Quick Jump Actions
  document.getElementById('add-project-btn')?.addEventListener('click', () => openProjectModal(null));
  document.getElementById('quick-add-project')?.addEventListener('click', () => {
    switchTab('projects');
    openProjectModal(null);
  });
  document.getElementById('quick-add-memory')?.addEventListener('click', () => {
    switchTab('memories');
    memoryManager?.openComposer(null);
  });
  document.getElementById('quick-add-journal')?.addEventListener('click', () => {
    switchTab('journal');
    journalManager?.openComposer(null);
  });
  document.getElementById('quick-add-dp')?.addEventListener('click', () => {
    switchTab('digital-presence');
    digitalPresenceManager?.openComposer(null);
  });

  // Skills & sections
  document.getElementById('add-category-btn')?.addEventListener('click', async () => {
    const input = document.getElementById('new-category-input');
    const name = input?.value.trim() || '';
    if (!name) return;
    const skillsData = state.data.skills || { categories: [], items: [] };
    const cats = Array.isArray(skillsData.categories) ? skillsData.categories : [];
    if (cats.includes(name)) {
      showToast('Category already exists.', true);
      return;
    }
    const previousSkills = state.data.skills;
    input.value = '';
    state.data.skills = { ...skillsData, categories: [...cats, name] };
    try {
      await persistSiteDoc('skills', 'skills.json', state.data.skills);
      renderAllPanels();
      showToast('Skill category added.');
    } catch (err) {
      state.data.skills = previousSkills;
      renderAllPanels();
      showToast(err.message || 'Could not add skill category.', true);
    }
  });
  document.getElementById('add-skill-btn')?.addEventListener('click', () => openSkillModal(null));
  document.getElementById('add-education-btn')?.addEventListener('click', () => openEducationModal(null));
  document.getElementById('add-achievement-btn')?.addEventListener('click', () => openAchievementModal(null));
  document.getElementById('add-experience-btn')?.addEventListener('click', () => openExperienceModal(null));

  // Contact Preview & Save
  ['cset-enabled', 'cset-endpoint', 'cset-email', 'cset-success', 'cset-error'].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener('input', renderContactPreview);
    el?.addEventListener('change', renderContactPreview);
  });

  document.querySelectorAll('[data-preview-state]').forEach((btn) => {
    btn.addEventListener('click', () => {
      contactPreviewState = btn.getAttribute('data-preview-state') || 'idle';
      document.querySelectorAll('[data-preview-state]').forEach((other) => other.classList.toggle('is-active', other === btn));
      renderContactPreview();
    });
  });

  document.getElementById('contact-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const enabled = Boolean(document.getElementById('cset-enabled')?.checked);
    const endpoint = document.getElementById('cset-endpoint')?.value.trim() || '';
    const displayedEmail = document.getElementById('cset-email')?.value.trim() || '';
    const successMessage = document.getElementById('cset-success')?.value.trim() || FORMSPREE_CONFIG.defaultSuccessMessage;
    const errorMessage = document.getElementById('cset-error')?.value.trim() || FORMSPREE_CONFIG.defaultErrorMessage;

    if (endpoint && !isValidFormspreeEndpoint(endpoint)) {
      showToast('Enter a valid Formspree endpoint (https://formspree.io/f/your_form_id).', true);
      return;
    }

    try {
      const updatedSettings = {
        ...(state.data.settings || {}),
        contact: { enabled, formspreeEndpoint: endpoint, successMessage, errorMessage },
      };
      state.data.settings = updatedSettings;
      await persistSiteDoc('settings', 'settings.json', updatedSettings);

      if (displayedEmail && displayedEmail !== (state.data.profile?.email || '')) {
        const updatedProfile = { ...(state.data.profile || {}), email: displayedEmail, updatedAt: new Date().toISOString() };
        state.data.profile = updatedProfile;
        await persistSiteDoc('profile', 'profile.json', updatedProfile);
      }

      renderAllPanels();
      showToast('Contact settings saved.');
    } catch (err) {
      showToast(err.message || 'Could not save contact settings.', true);
    }
  });

  // Website Settings Save + Export Public JSON Bundle
  document.getElementById('settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const keys = [
      'about',
      'skills',
      'projects',
      'education',
      'achievements',
      'experience',
      'memories',
      'journal',
      'digitalPresence',
      'contact',
    ];
    const sectionVisibility = {};
    keys.forEach((k) => {
      sectionVisibility[k] = Boolean(form.querySelector(`input[name="vis_${k}"]`)?.checked);
    });

    try {
      const updated = {
        ...(state.data.settings || {}),
        siteTitle: document.getElementById('set-title').value.trim(),
        defaultTheme: document.getElementById('set-theme').value,
        seoDescription: document.getElementById('set-desc').value.trim(),
        favicon: document.getElementById('set-favicon').value.trim() || './favicon.svg',
        footerText: document.getElementById('set-footer').value.trim(),
        sectionVisibility,
      };
      state.data.settings = updated;
      await persistSiteDoc('settings', 'settings.json', updated);
      renderAllPanels();
      showToast('Website settings saved.');
    } catch (err) {
      showToast(err.message || 'Could not save settings.', true);
    }
  });

  // Backup & Export actions (Settings -> Backup & Export)
  document.getElementById('refresh-backup-summary-btn')?.addEventListener('click', () => {
    renderBackupPanel();
    const ok = state.lastBackupValidation?.valid;
    showToast(ok ? 'Backup validation passed.' : 'Backup validation found issues.', !ok);
  });

  document.getElementById('download-complete-zip-btn')?.addEventListener('click', () => {
    const validation = buildValidatedPublicBackup(state.data, {
      loadedCollections: state.loadedCollections,
    });
    renderBackupPanel();
    if (!validation.valid) {
      showToast(validation.errors[0] || 'Export blocked by pre-export validation.', true);
      return;
    }
    try {
      const zipBytes = buildPublicBackupZipBytes(validation);
      const dateStamp = validation.manifest.exportedAt.slice(0, 10);
      const filename = `portfolio-public-backup-${dateStamp}.zip`;
      downloadBlobFile(filename, new Blob([zipBytes], { type: 'application/zip' }));
      logAdminAuditEvent(
        'backup_zip_exported',
        `Exported ${filename} (${validation.summary.totalPublishedRecords} published records)`
      ).catch(() => {});
      showToast(`Downloaded ${filename} (published public data only; upload manually to GitHub data/).`);
    } catch (err) {
      showToast(err?.message || 'Could not build backup ZIP archive.', true);
    }
  });
}

async function initManagers() {
  viewerInstance = initMemoryViewer({ rootPrefix: '..', allowBlob: true });

  memoryManager = createMemoryManager({
    getMemoriesState: () => state.data.memories,
    onSaveMemory: async (entry) => {
      const items = state.data.memories?.items || [];
      const exists = items.some((m) => m.id === entry.id);
      const nextItems = exists ? items.map((m) => (m.id === entry.id ? entry : m)) : [entry, ...items];
      state.data.memories = { ...(state.data.memories || {}), items: nextItems };
      await saveCollectionEntry('memories', entry, 'memories.json', state.data.memories);
      renderAllPanels();
      showToast(entry.status === 'published' ? 'Memory published.' : 'Memory draft saved.');
    },
    onDeleteMemory: async (id) => {
      const nextItems = (state.data.memories?.items || []).filter((m) => m.id !== id);
      state.data.memories = { ...(state.data.memories || {}), items: nextItems };
      await deleteCollectionEntry('memories', id, 'memories.json', state.data.memories);
      renderAllPanels();
      showToast('Memory deleted.');
    },
    onSaveCategories: async (categories) => {
      state.data.memories = { ...(state.data.memories || {}), categories };
      await syncLocalPublicJson('memories.json', state.data.memories);
      showToast('Memory categories updated.');
    },
    onPreviewMemory: (mem) => viewerInstance?.openMemory(mem),
    onConfirm: (msg) => confirmAction(msg, 'Delete Memory'),
    showToast,
  });
  memoryManager.init();

  journalManager = createJournalManager({
    getJournalState: () => state.data.journal,
    onSaveEntry: async (entry) => {
      const items = state.data.journal?.items || [];
      const exists = items.some((j) => j.id === entry.id);
      const nextItems = exists ? items.map((j) => (j.id === entry.id ? entry : j)) : [entry, ...items];
      state.data.journal = { ...(state.data.journal || {}), items: nextItems };
      await saveCollectionEntry('journal', entry, 'journal.json', state.data.journal);
      renderAllPanels();
      showToast(entry.status === 'published' ? 'Journal article published.' : 'Journal draft saved.');
    },
    onDeleteEntry: async (id) => {
      const nextItems = (state.data.journal?.items || []).filter((j) => j.id !== id);
      state.data.journal = { ...(state.data.journal || {}), items: nextItems };
      await deleteCollectionEntry('journal', id, 'journal.json', state.data.journal);
      renderAllPanels();
      showToast('Journal article deleted.');
    },
    onSaveCategories: async (categories) => {
      state.data.journal = { ...(state.data.journal || {}), categories };
      await syncLocalPublicJson('journal.json', state.data.journal);
      showToast('Journal categories updated.');
    },
    onPreviewEntry: (entry) => openJournalPreviewModal(entry),
    onConfirm: (msg) => confirmAction(msg, 'Delete Article'),
    showToast,
  });
  journalManager.init();

  digitalPresenceManager = createDigitalPresenceManager({
    getDigitalPresenceState: () => state.data.digitalPresence,
    onSaveAll: async (nextData) => {
      state.data.digitalPresence = nextData;
      await persistSiteDoc('digitalPresence', 'digitalPresence.json', nextData);
      renderAllPanels();
      showToast('Digital Presence updated.');
    },
    onConfirm: (msg) => confirmAction(msg, 'Delete Platform'),
    showToast,
  });
  digitalPresenceManager.init();
}

async function verifyUserAndOpenDashboard(user) {
  const verificationSeq = ++activeAuthVerificationSeq;
  state.currentFirebaseUser = user || null;

  if (!user) {
    showAuthGate('', 'info', { view: 'login' });
    return;
  }

  // Firestore Security Rules require a verified email address for admin access
  if (!user.emailVerified) {
    const labelEl = document.getElementById('verify-email-account-label');
    if (labelEl) labelEl.textContent = user.email || user.uid || 'Signed-in account';
    showAuthGate(
      'Click "Send Verification Email", confirm the link in your inbox, then tap "I Verified My Email — Continue".',
      'info',
      { view: 'verify_email' }
    );
    return;
  }

  showAuthGate(
    'Verifying administrator permissions with Firebase Firestore Security Rules...',
    'loading',
    { view: 'loading' }
  );

  try {
    const res = await verifyCurrentAdminSession();
    if (verificationSeq !== activeAuthVerificationSeq) return;

    state.adminSession = res?.admin || { uid: user.uid, email: user.email || '' };
    showDashboardShell();
    await loadAllWorkspaceData({ showNotice: false });
    if (verificationSeq === activeAuthVerificationSeq) {
      showToast('Signed in to Personal Control System.');
    }
  } catch (err) {
    if (verificationSeq !== activeAuthVerificationSeq) return;

    if (err?.needsEmailVerification) {
      const labelEl = document.getElementById('verify-email-account-label');
      if (labelEl) labelEl.textContent = user.email || user.uid || 'Signed-in account';
      showAuthGate(
        err.message || 'Verify your administrator email address to continue.',
        'info',
        { view: 'verify_email' }
      );
      return;
    }

    if (err?.status === 403) {
      const accountEl = document.getElementById('unauthorized-account-label');
      if (accountEl) {
        accountEl.textContent = user.email || user.uid || 'Signed-in account';
      }
      const uidEl = document.getElementById('unauthorized-uid-label');
      if (uidEl) {
        uidEl.textContent = user.uid || 'Unavailable';
      }
      showAuthGate(err.message || 'This account is not authorized for admin access.', 'error', {
        view: 'unauthorized',
      });
      return;
    }

    if (err?.status === 401) {
      await logoutAdmin();
      showAuthGate(err.message || 'Your session expired. Sign in again.', 'error', {
        view: 'login',
      });
      return;
    }

    const detailEl = document.getElementById('backend-error-detail');
    if (detailEl) {
      detailEl.textContent =
        err?.message ||
        'Could not confirm administrator authorization with Firebase.';
    }
    showAuthGate(
      err?.message || 'Verification failed. Access stays locked until verified.',
      'error',
      { view: 'backend_error' }
    );
  }
}

async function initializeAuthFlow() {
  if (typeof authUnsubscribe === 'function') {
    authUnsubscribe();
    authUnsubscribe = null;
  }

  showAuthGate('Initializing Firebase Authentication...', 'loading', {
    view: 'loading',
  });

  const initState = await initializeAdminClient();
  state.backendConfigured = Boolean(initState.firebaseReady);

  if (!initState.firebaseReady) {
    const listEl = document.getElementById('auth-config-list');
    if (listEl) {
      listEl.replaceChildren();
      (initState.missingItems || []).forEach((item) => {
        listEl.appendChild(createEl('li', 'manual-key-code', `Required: ${item}`));
      });
    }
    showAuthGate(
      'Firebase web configuration could not be loaded. Check firebase-applet-config.json.',
      'error',
      { view: 'config_required' }
    );
    return;
  }

  try {
    let initialHandled = false;
    authUnsubscribe = await observeAdminAuthState((user) => {
      // Avoid duplicate verification when the user just submitted the login form manually
      if (initialHandled && state.currentFirebaseUser?.uid === user?.uid && state.authenticated) {
        return;
      }
      initialHandled = true;
      verifyUserAndOpenDashboard(user);
    });
  } catch (err) {
    showAuthGate(
      err?.message || 'Failed to subscribe to Firebase Authentication state.',
      'error',
      { view: 'backend_error' }
    );
  }
}

async function bootAdmin() {
  bindEvents();
  await initManagers();
  await initializeAuthFlow();
}

document.addEventListener('DOMContentLoaded', bootAdmin);
