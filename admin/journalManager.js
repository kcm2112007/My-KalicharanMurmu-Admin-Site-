import { resolveAssetUrl } from '../assets/js/dataService.js';
import {
  DEFAULT_JOURNAL_CATEGORIES,
  estimateReadingTime,
  formatJournalDate,
  slugifyTitle,
} from '../assets/js/journalService.js';
import { probeImageLoadable, validateImageReference } from './imageReferenceHelper.js';

export function createJournalManager({
  getJournalState,
  onSaveEntry,
  onDeleteEntry,
  onSaveCategories,
  onPreviewEntry,
  onConfirm,
  showToast,
}) {
  let activeFilter = 'all';
  let editingId = null;
  let lastValidCoverSrc = '';

  const els = {
    catList: document.getElementById('journal-categories-list'),
    newCatInput: document.getElementById('new-journal-category-input'),
    addCatBtn: document.getElementById('add-journal-category-btn'),
    listCard: document.getElementById('journal-list-card'),
    composerCard: document.getElementById('journal-composer-card'),
    tbody: document.getElementById('journal-tbody'),
    empty: document.getElementById('journal-admin-empty'),
    filterBtns: document.querySelectorAll('[data-journal-filter]'),
    addBtn: document.getElementById('add-journal-btn'),
    cancelBtn: document.getElementById('journal-cancel-btn'),
    heading: document.getElementById('journal-composer-heading'),
    title: document.getElementById('journal-title-input'),
    slug: document.getElementById('journal-slug-input'),
    category: document.getElementById('journal-category-input'),
    publishedAt: document.getElementById('journal-date-input'),
    excerpt: document.getElementById('journal-excerpt-input'),
    content: document.getElementById('journal-content-input'),
    coverUrl: document.getElementById('journal-cover-input'),
    coverValidateBtn: document.getElementById('journal-cover-validate-btn'),
    coverRemoveBtn: document.getElementById('journal-cover-remove-btn'),
    coverStatus: document.getElementById('journal-cover-status'),
    coverPreview: document.getElementById('journal-cover-preview'),
    tags: document.getElementById('journal-tags-input'),
    featured: document.getElementById('journal-featured-input'),
    previewBtn: document.getElementById('journal-preview-btn'),
    saveDraftBtn: document.getElementById('journal-save-draft-btn'),
    publishBtn: document.getElementById('journal-publish-btn'),
  };

  function getCategories() {
    const state = getJournalState();
    return Array.isArray(state?.categories) && state.categories.length > 0
      ? state.categories
      : [...DEFAULT_JOURNAL_CATEGORIES];
  }

  function getItems() {
    const state = getJournalState();
    return Array.isArray(state?.items) ? state.items : [];
  }

  function populateCategorySelect(selected) {
    if (!els.category) return;
    const cats = getCategories();
    els.category.replaceChildren();
    for (const c of cats) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      if (c === selected) opt.selected = true;
      els.category.appendChild(opt);
    }
  }

  function renderCategories() {
    if (!els.catList) return;
    const cats = getCategories();
    els.catList.replaceChildren();
    for (const cat of cats) {
      const chip = document.createElement('span');
      chip.className = 'category-chip';
      const label = document.createElement('span');
      label.textContent = cat;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remove category ${cat}`);
      rm.addEventListener('click', async () => {
        if (cats.length <= 1) {
          showToast('Keep at least one journal category.', true);
          return;
        }
        try {
          await onSaveCategories(cats.filter((c) => c !== cat));
          renderCategories();
        } catch (err) {
          showToast(err.message || 'Could not remove journal category.', true);
        }
      });
      chip.append(label, rm);
      els.catList.appendChild(chip);
    }
  }

  function setCoverStatus(message = '', tone = 'info') {
    if (!els.coverStatus) return;
    els.coverStatus.hidden = !message;
    els.coverStatus.textContent = message;
    els.coverStatus.className = `upload-status-text${tone === 'error' ? ' is-error' : tone === 'success' ? ' is-success' : ''}`;
  }

  function updateCoverPreview() {
    if (!els.coverPreview) return;
    const val = els.coverUrl?.value.trim() || '';
    if (els.coverRemoveBtn) els.coverRemoveBtn.hidden = !val;
    const check = validateImageReference(val, { allowEmpty: true });
    if (check.valid && check.normalized) {
      const resolved = resolveAssetUrl(check.normalized, '..');
      els.coverPreview.src = resolved;
      els.coverPreview.hidden = false;
      lastValidCoverSrc = resolved;
    } else if (!val) {
      els.coverPreview.removeAttribute('src');
      els.coverPreview.hidden = true;
      lastValidCoverSrc = '';
    }
  }

  function openComposer(entry = null) {
    editingId = entry?.id || null;
    if (els.heading) {
      els.heading.textContent = editingId ? 'Edit Journal Article' : 'Compose Journal Article';
    }
    if (els.title) els.title.value = entry?.title || '';
    if (els.slug) els.slug.value = entry?.slug || '';
    if (els.publishedAt) els.publishedAt.value = entry?.publishedAt ? entry.publishedAt.slice(0, 10) : new Date().toISOString().slice(0, 10);
    if (els.excerpt) els.excerpt.value = entry?.excerpt || '';
    if (els.content) els.content.value = entry?.content || '';
    if (els.coverUrl) els.coverUrl.value = entry?.coverImage || '';
    if (els.tags) els.tags.value = Array.isArray(entry?.tags) ? entry.tags.join(', ') : '';
    if (els.featured) els.featured.checked = Boolean(entry?.featured);

    populateCategorySelect(entry?.category || getCategories()[0]);
    setCoverStatus('');
    updateCoverPreview();

    if (els.listCard) els.listCard.hidden = true;
    if (els.composerCard) els.composerCard.hidden = false;
  }

  function closeComposer() {
    editingId = null;
    if (els.composerCard) els.composerCard.hidden = true;
    if (els.listCard) els.listCard.hidden = false;
  }

  function buildPayload(status) {
    const title = els.title?.value.trim() || '';
    const content = els.content?.value.trim() || '';
    if (!title || !content) {
      throw new Error('Article title and content body are required.');
    }

    const existing = getItems().find((i) => i.id === editingId);
    const id = editingId || `journal-${Date.now().toString(36)}`;
    const slug = slugifyTitle(els.slug?.value.trim() || title);
    const excerpt = els.excerpt?.value.trim() || content.slice(0, 180);
    const coverCheck = validateImageReference(els.coverUrl?.value.trim() || '', { allowEmpty: true });
    if (!coverCheck.valid) {
      throw new Error(coverCheck.error);
    }
    const coverImage = coverCheck.normalized;

    const tags = (els.tags?.value || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 12);

    return {
      id,
      title,
      slug,
      excerpt,
      content,
      category: els.category?.value || getCategories()[0] || 'Articles',
      tags,
      coverImage,
      readingTime: estimateReadingTime(content),
      publishedAt: els.publishedAt?.value.trim() || new Date().toISOString().slice(0, 10),
      featured: Boolean(els.featured?.checked),
      status: status === 'published' ? 'published' : 'draft',
      order: existing?.order ?? getItems().length + 1,
    };
  }

  function renderTable() {
    renderCategories();
    if (!els.tbody || !els.empty) return;

    const sorted = [...getItems()].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    const filtered = sorted.filter((item) => {
      if (activeFilter === 'published') return item.status === 'published';
      if (activeFilter === 'draft') return item.status !== 'published';
      if (activeFilter === 'featured') return Boolean(item.featured);
      return true;
    });

    els.tbody.replaceChildren();
    els.empty.hidden = filtered.length > 0;

    filtered.forEach((entry, idx) => {
      const tr = document.createElement('tr');

      const orderTd = document.createElement('td');
      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn btn-ghost btn-sm';
      upBtn.textContent = '↑';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', async () => {
        const prev = filtered[idx - 1];
        if (!prev) return;
        const reindexed = filtered.map((item, i) => ({ ...item, order: i + 1 }));
        try {
          await onSaveEntry({ ...reindexed[idx], order: idx });
          await onSaveEntry({ ...reindexed[idx - 1], order: idx + 1 });
        } catch (err) {
          showToast(err.message || 'Could not reorder article.', true);
        }
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn btn-ghost btn-sm';
      downBtn.textContent = '↓';
      downBtn.disabled = idx === filtered.length - 1;
      downBtn.addEventListener('click', async () => {
        const next = filtered[idx + 1];
        if (!next) return;
        const reindexed = filtered.map((item, i) => ({ ...item, order: i + 1 }));
        try {
          await onSaveEntry({ ...reindexed[idx], order: idx + 2 });
          await onSaveEntry({ ...reindexed[idx + 1], order: idx + 1 });
        } catch (err) {
          showToast(err.message || 'Could not reorder article.', true);
        }
      });
      orderTd.append(upBtn, downBtn);

      const titleTd = document.createElement('td');
      const strong = document.createElement('strong');
      strong.textContent = entry.title;
      const sub = document.createElement('div');
      sub.className = 'field-hint';
      sub.textContent = `${entry.category || 'Articles'} · ${formatJournalDate(entry.publishedAt)} · ${entry.readingTime || ''}`;
      titleTd.append(strong, sub);

      const statusTd = document.createElement('td');
      const statusLabel = document.createElement('span');
      statusLabel.className = `status-label ${entry.status === 'published' ? 'is-published' : 'is-draft'}`;
      statusLabel.textContent = entry.status === 'published' ? 'Published' : 'Draft';
      statusTd.appendChild(statusLabel);

      const featTd = document.createElement('td');
      featTd.textContent = entry.featured ? 'Featured' : 'Standard';

      const actTd = document.createElement('td');
      const wrap = document.createElement('div');
      wrap.className = 'table-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-sm';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => openComposer(entry));

      const togglePubBtn = document.createElement('button');
      togglePubBtn.type = 'button';
      togglePubBtn.className = 'btn btn-secondary btn-sm';
      togglePubBtn.textContent = entry.status === 'published' ? 'Unpublish' : 'Publish';
      togglePubBtn.addEventListener('click', async () => {
        try {
          await onSaveEntry({
            ...entry,
            status: entry.status === 'published' ? 'draft' : 'published',
          });
        } catch (err) {
          showToast(err.message || 'Could not update article status.', true);
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger btn-sm';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const confirmed = await onConfirm(`Delete "${entry.title}" permanently?`);
        if (!confirmed) return;
        try {
          await onDeleteEntry(entry.id);
        } catch (err) {
          showToast(err.message || 'Could not delete article.', true);
        }
      });

      wrap.append(editBtn, togglePubBtn, delBtn);
      actTd.appendChild(wrap);

      tr.append(orderTd, titleTd, statusTd, featTd, actTd);
      els.tbody.appendChild(tr);
    });
  }

  function init() {
    els.filterBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        activeFilter = btn.getAttribute('data-journal-filter') || 'all';
        els.filterBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
        renderTable();
      });
    });

    els.addCatBtn?.addEventListener('click', async () => {
      const val = els.newCatInput?.value.trim() || '';
      if (!val) return;
      const cats = getCategories();
      if (cats.includes(val)) {
        showToast('Category already exists.', true);
        return;
      }
      try {
        await onSaveCategories([...cats, val]);
        if (els.newCatInput) els.newCatInput.value = '';
        renderCategories();
      } catch (err) {
        showToast(err.message || 'Could not add journal category.', true);
      }
    });

    els.addBtn?.addEventListener('click', () => openComposer(null));
    els.cancelBtn?.addEventListener('click', closeComposer);
    els.title?.addEventListener('input', () => {
      if (!editingId && els.slug) {
        els.slug.value = slugifyTitle(els.title.value);
      }
    });
    els.coverUrl?.addEventListener('input', () => {
      setCoverStatus('');
      updateCoverPreview();
    });

    els.coverValidateBtn?.addEventListener('click', async () => {
      const raw = els.coverUrl?.value.trim() || '';
      if (!raw) {
        setCoverStatus('Enter an HTTPS URL or ./assets/images/journal/... path first.', 'error');
        return;
      }
      els.coverValidateBtn.disabled = true;
      els.coverValidateBtn.textContent = 'Checking...';
      try {
        const probe = await probeImageLoadable(raw, { rootPrefix: '..' });
        if (probe.ok) {
          if (els.coverUrl) els.coverUrl.value = probe.normalized;
          if (els.coverPreview) {
            els.coverPreview.src = probe.resolvedSrc;
            els.coverPreview.hidden = false;
          }
          lastValidCoverSrc = probe.resolvedSrc;
          if (els.coverRemoveBtn) els.coverRemoveBtn.hidden = false;
          setCoverStatus(
            probe.width && probe.height
              ? `Cover image verified (${probe.width}×${probe.height}).`
              : 'Cover image verified.',
            'success'
          );
          showToast('Journal cover image verified.');
        } else {
          if (lastValidCoverSrc && els.coverPreview) {
            els.coverPreview.src = lastValidCoverSrc;
            els.coverPreview.hidden = false;
          }
          setCoverStatus(`${probe.error} Existing preview preserved.`, 'error');
          showToast(probe.error || 'Cover image validation failed.', true);
        }
      } finally {
        els.coverValidateBtn.disabled = false;
        els.coverValidateBtn.textContent = 'Validate & Preview';
      }
    });

    els.coverRemoveBtn?.addEventListener('click', () => {
      if (els.coverUrl) els.coverUrl.value = '';
      lastValidCoverSrc = '';
      setCoverStatus('Cover image removed.');
      updateCoverPreview();
    });

    els.previewBtn?.addEventListener('click', () => {
      try {
        const entry = buildPayload('draft');
        onPreviewEntry(entry);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    els.saveDraftBtn?.addEventListener('click', async () => {
      try {
        const entry = buildPayload('draft');
        await onSaveEntry(entry);
        closeComposer();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    els.publishBtn?.addEventListener('click', async () => {
      try {
        const entry = buildPayload('published');
        await onSaveEntry(entry);
        closeComposer();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  return { init, renderTable, openComposer, closeComposer };
}
