import { resolveAssetUrl } from '../assets/js/dataService.js';
import {
  DEFAULT_MEMORY_CATEGORIES,
  formatMemoryDate,
  normalizeMemoryImages,
} from '../assets/js/memoriesService.js';
import { probeImageLoadable, validateImageReference } from './imageReferenceHelper.js';

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

export function createMemoryManager({
  getMemoriesState,
  onSaveMemory,
  onDeleteMemory,
  onSaveCategories,
  onPreviewMemory,
  onConfirm,
  showToast,
}) {
  let listFilter = 'all';
  let editingId = null;
  let draftImages = [];
  let coverIndex = 0;

  const getCategories = () => {
    const raw = getMemoriesState();
    return Array.isArray(raw?.categories) && raw.categories.length > 0
      ? raw.categories
      : [...DEFAULT_MEMORY_CATEGORIES];
  };

  const getItems = () => {
    const raw = getMemoriesState();
    return Array.isArray(raw?.items) ? raw.items : [];
  };

  const populateCategorySelect = (selectedCategory = '') => {
    const select = document.getElementById('mem-category');
    if (!select) return;
    const categories = getCategories();
    select.replaceChildren();

    const noneOpt = createEl('option', '', 'Uncategorized');
    noneOpt.value = '';
    select.appendChild(noneOpt);

    const allCats =
      selectedCategory && !categories.includes(selectedCategory)
        ? [...categories, selectedCategory]
        : categories;

    for (const cat of allCats) {
      const opt = createEl('option', '', cat);
      opt.value = cat;
      opt.selected = cat === selectedCategory;
      select.appendChild(opt);
    }
  };

  const renderDraftImagesGrid = () => {
    const grid = document.getElementById('mem-images-preview-grid');
    const emptyNote = document.getElementById('mem-images-empty');
    if (!grid || !emptyNote) return;

    grid.replaceChildren();
    emptyNote.hidden = draftImages.length > 0;
    if (coverIndex >= draftImages.length) coverIndex = 0;

    draftImages.forEach((imgItem, idx) => {
      const card = createEl('div', `mem-img-tile${idx === coverIndex ? ' is-cover' : ''}`);
      const img = document.createElement('img');
      const initialCheck = validateImageReference(imgItem.url, { allowEmpty: true });
      const initialSrc =
        initialCheck.valid && initialCheck.normalized ? resolveAssetUrl(initialCheck.normalized, '..') : '';
      img.src = initialSrc;
      img.alt = imgItem.alt || 'Memory preview';
      img.referrerPolicy = 'no-referrer';
      if (!initialSrc) img.hidden = true;
      card.appendChild(img);

      const statusNote = createEl('p', 'upload-status-text', '');
      statusNote.hidden = true;

      const pathInput = createEl('input', 'form-input');
      pathInput.type = 'text';
      pathInput.placeholder = 'https://... or ./assets/images/memories/photo.jpg';
      pathInput.value = imgItem.url || '';
      pathInput.setAttribute('aria-label', `Image URL or repository path for photo ${idx + 1}`);
      pathInput.addEventListener('input', () => {
        imgItem.url = pathInput.value.trim();
        const check = validateImageReference(imgItem.url, { allowEmpty: true });
        if (check.valid && check.normalized) {
          img.hidden = false;
          img.src = resolveAssetUrl(check.normalized, '..');
          statusNote.hidden = true;
        } else if (!imgItem.url) {
          img.hidden = true;
          img.removeAttribute('src');
          statusNote.hidden = true;
        }
      });
      card.appendChild(pathInput);
      card.appendChild(statusNote);

      const altInput = createEl('input', 'form-input');
      altInput.type = 'text';
      altInput.placeholder = 'Alt description (optional)';
      altInput.value = imgItem.alt || '';
      altInput.setAttribute('aria-label', `Alt text for photo ${idx + 1}`);
      altInput.addEventListener('input', () => {
        imgItem.alt = altInput.value;
      });
      card.appendChild(altInput);

      const actions = createEl('div', 'table-actions');

      const coverBtn = createEl(
        'button',
        `btn btn-sm ${idx === coverIndex ? 'btn-primary' : 'btn-secondary'}`,
        idx === coverIndex ? 'Cover' : 'Set Cover'
      );
      coverBtn.type = 'button';
      coverBtn.addEventListener('click', () => {
        coverIndex = idx;
        renderDraftImagesGrid();
      });

      const validateBtn = createEl('button', 'btn btn-secondary btn-sm', 'Validate');
      validateBtn.type = 'button';
      validateBtn.addEventListener('click', async () => {
        const previousSrc = img.getAttribute('src') || '';
        const wasHidden = img.hidden;
        validateBtn.disabled = true;
        validateBtn.textContent = 'Checking...';
        try {
          const probe = await probeImageLoadable(pathInput.value, { rootPrefix: '..' });
          if (probe.ok) {
            imgItem.url = probe.normalized;
            pathInput.value = probe.normalized;
            img.hidden = false;
            img.src = probe.resolvedSrc;
            statusNote.hidden = false;
            statusNote.className = 'upload-status-text is-success';
            statusNote.textContent =
              probe.width && probe.height
                ? `Verified (${probe.width}×${probe.height})`
                : 'Image reference verified.';
            showToast(`Photo #${idx + 1} verified.`);
          } else {
            if (previousSrc) {
              img.src = previousSrc;
              img.hidden = wasHidden;
            }
            statusNote.hidden = false;
            statusNote.className = 'upload-status-text is-error';
            statusNote.textContent = probe.error || 'Could not load image.';
            showToast(probe.error || `Photo #${idx + 1} failed validation.`, true);
          }
        } finally {
          validateBtn.disabled = false;
          validateBtn.textContent = 'Validate';
        }
      });

      const leftBtn = createEl('button', 'btn btn-ghost btn-sm', '←');
      leftBtn.type = 'button';
      leftBtn.disabled = idx === 0;
      leftBtn.addEventListener('click', () => {
        const target = idx - 1;
        const [moved] = draftImages.splice(idx, 1);
        draftImages.splice(target, 0, moved);
        if (coverIndex === idx) coverIndex = target;
        else if (coverIndex === target) coverIndex = idx;
        renderDraftImagesGrid();
      });

      const rightBtn = createEl('button', 'btn btn-ghost btn-sm', '→');
      rightBtn.type = 'button';
      rightBtn.disabled = idx === draftImages.length - 1;
      rightBtn.addEventListener('click', () => {
        const target = idx + 1;
        const [moved] = draftImages.splice(idx, 1);
        draftImages.splice(target, 0, moved);
        if (coverIndex === idx) coverIndex = target;
        else if (coverIndex === target) coverIndex = idx;
        renderDraftImagesGrid();
      });

      const rmBtn = createEl('button', 'btn btn-danger btn-sm', 'Remove');
      rmBtn.type = 'button';
      rmBtn.addEventListener('click', () => {
        draftImages.splice(idx, 1);
        if (coverIndex === idx) coverIndex = 0;
        else if (coverIndex > idx) coverIndex -= 1;
        renderDraftImagesGrid();
      });

      actions.append(coverBtn, validateBtn, leftBtn, rightBtn, rmBtn);
      card.appendChild(actions);
      grid.appendChild(card);
    });
  };

  const openComposer = (existing = null) => {
    editingId = existing?.id || null;

    const listCard = document.getElementById('memories-list-card');
    const composerCard = document.getElementById('memory-composer-card');
    const heading = document.getElementById('mem-composer-heading');
    if (listCard) listCard.hidden = true;
    if (composerCard) composerCard.hidden = false;
    if (heading) heading.textContent = existing ? 'Edit Memory Post' : 'Compose New Memory';

    document.getElementById('mem-title').value = existing?.title || '';
    document.getElementById('mem-caption').value = existing?.caption || '';
    document.getElementById('mem-date').value = existing?.memoryDate || todayIsoDate();
    document.getElementById('mem-location').value = existing?.location || '';
    populateCategorySelect(existing?.category || '');
    document.getElementById('mem-tags').value = Array.isArray(existing?.tags) ? existing.tags.join(', ') : '';
    document.getElementById('mem-alt').value = existing?.altText || '';
    document.getElementById('mem-featured').checked = Boolean(existing?.featured);

    const normalized = existing ? normalizeMemoryImages(existing) : [];
    draftImages = normalized.map((img, i) => ({
      id: `existing-${i}-${Date.now()}`,
      url: img.url,
      alt: img.alt || '',
    }));

    const coverIdx = existing?.coverImage
      ? draftImages.findIndex((d) => d.url === existing.coverImage)
      : 0;
    coverIndex = coverIdx >= 0 ? coverIdx : 0;
    renderDraftImagesGrid();
  };

  const closeComposer = () => {
    draftImages = [];
    editingId = null;
    const listCard = document.getElementById('memories-list-card');
    const composerCard = document.getElementById('memory-composer-card');
    if (composerCard) composerCard.hidden = true;
    if (listCard) listCard.hidden = false;
  };

  const buildPayload = (targetStatus) => {
    const title = document.getElementById('mem-title')?.value.trim() || '';
    const caption = document.getElementById('mem-caption')?.value.trim() || '';
    const memoryDate = document.getElementById('mem-date')?.value.trim() || todayIsoDate();
    const location = document.getElementById('mem-location')?.value.trim() || '';
    const category = document.getElementById('mem-category')?.value.trim() || '';
    const tags = (document.getElementById('mem-tags')?.value || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 15);
    const altText = document.getElementById('mem-alt')?.value.trim() || '';
    const featured = Boolean(document.getElementById('mem-featured')?.checked);

    if (!caption) {
      throw new Error('Please write a caption or experience description.');
    }
    if (draftImages.length === 0) {
      throw new Error('Add at least one valid HTTPS image URL or ./assets/images/... repository path.');
    }

    const preparedImages = draftImages.map((d, idx) => {
      const check = validateImageReference(d.url, { allowEmpty: false });
      if (!check.valid) {
        throw new Error(`Photo #${idx + 1}: ${check.error}`);
      }
      return {
        url: check.normalized,
        alt: (d.alt || altText || title || 'Memory photograph').trim(),
      };
    });

    const items = getItems();
    const existing = editingId ? items.find((m) => m.id === editingId) : null;
    const coverImage = preparedImages[coverIndex]?.url || preparedImages[0]?.url || '';
    const publishedDate =
      targetStatus === 'published'
        ? existing?.publishedDate || existing?.publishedAt || new Date().toISOString()
        : existing?.publishedDate || existing?.publishedAt || '';

    return {
      id: editingId || `mem-${Date.now().toString(36)}`,
      title,
      caption,
      images: preparedImages,
      coverImage,
      memoryDate,
      publishedDate,
      location,
      category,
      tags,
      featured,
      status: targetStatus === 'published' ? 'published' : 'draft',
      altText: altText || preparedImages[0]?.alt || '',
      order: existing?.order ?? items.length + 1,
    };
  };

  const renderTable = () => {
    const categories = getCategories();
    const items = getItems();

    const catList = document.getElementById('memory-categories-list');
    if (catList) {
      catList.replaceChildren();
      categories.forEach((cat) => {
        const chip = createEl('span', 'category-chip');
        chip.appendChild(createEl('span', '', cat));
        const rmBtn = createEl('button', '', '×');
        rmBtn.type = 'button';
        rmBtn.setAttribute('aria-label', `Remove category ${cat}`);
        rmBtn.addEventListener('click', async () => {
          if (categories.length <= 1) {
            showToast('Keep at least one memory category.', true);
            return;
          }
          try {
            await onSaveCategories(categories.filter((c) => c !== cat));
            renderTable();
          } catch (err) {
            showToast(err.message || 'Could not remove memory category.', true);
          }
        });
        chip.appendChild(rmBtn);
        catList.appendChild(chip);
      });
    }

    const tbody = document.getElementById('memories-tbody');
    const empty = document.getElementById('memories-admin-empty');
    if (!tbody || !empty) return;

    const sorted = [...items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    const filtered = sorted.filter((item) => {
      if (listFilter === 'published') return item.status === 'published';
      if (listFilter === 'draft') return item.status !== 'published';
      if (listFilter === 'featured') return Boolean(item.featured);
      return true;
    });

    tbody.replaceChildren();
    empty.hidden = filtered.length > 0;

    filtered.forEach((mem, idx) => {
      const tr = document.createElement('tr');

      const orderTd = document.createElement('td');
      const upBtn = createEl('button', 'btn btn-ghost btn-sm', '↑');
      upBtn.type = 'button';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', async () => {
        const prev = filtered[idx - 1];
        if (!prev) return;
        const reindexed = filtered.map((m, i) => ({ ...m, order: i + 1 }));
        try {
          await onSaveMemory({ ...reindexed[idx], order: idx });
          await onSaveMemory({ ...reindexed[idx - 1], order: idx + 1 });
        } catch (err) {
          showToast(err.message || 'Could not reorder memory.', true);
        }
      });
      const downBtn = createEl('button', 'btn btn-ghost btn-sm', '↓');
      downBtn.type = 'button';
      downBtn.disabled = idx === filtered.length - 1;
      downBtn.addEventListener('click', async () => {
        const next = filtered[idx + 1];
        if (!next) return;
        const reindexed = filtered.map((m, i) => ({ ...m, order: i + 1 }));
        try {
          await onSaveMemory({ ...reindexed[idx], order: idx + 2 });
          await onSaveMemory({ ...reindexed[idx + 1], order: idx + 1 });
        } catch (err) {
          showToast(err.message || 'Could not reorder memory.', true);
        }
      });
      orderTd.append(upBtn, downBtn);

      const summaryTd = document.createElement('td');
      const strong = createEl('strong', '', mem.title || 'Untitled Memory');
      const meta = createEl(
        'div',
        'field-hint',
        [
          formatMemoryDate(mem.memoryDate),
          mem.category,
          `${normalizeMemoryImages(mem).length} photo(s)`,
        ]
          .filter(Boolean)
          .join(' · ')
      );
      summaryTd.append(strong, meta);

      const statusTd = document.createElement('td');
      const isPub = mem.status === 'published';
      const badge = createEl(
        'span',
        `status-label ${isPub ? 'is-published' : 'is-draft'}`,
        isPub ? 'Published' : 'Draft'
      );
      statusTd.appendChild(badge);

      const featTd = document.createElement('td');
      featTd.textContent = mem.featured ? 'Featured' : 'Standard';

      const actTd = document.createElement('td');
      const actBtns = createEl('div', 'table-actions');

      const previewBtn = createEl('button', 'btn btn-secondary btn-sm', 'Preview');
      previewBtn.type = 'button';
      previewBtn.addEventListener('click', () => onPreviewMemory?.(mem));

      const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
      editBtn.type = 'button';
      editBtn.addEventListener('click', () => openComposer(mem));

      const pubBtn = createEl('button', 'btn btn-secondary btn-sm', isPub ? 'Unpublish' : 'Publish');
      pubBtn.type = 'button';
      pubBtn.addEventListener('click', async () => {
        const nextStatus = isPub ? 'draft' : 'published';
        try {
          await onSaveMemory({
            ...mem,
            status: nextStatus,
            publishedDate: nextStatus === 'published' ? mem.publishedDate || new Date().toISOString() : mem.publishedDate || '',
          });
        } catch (err) {
          showToast(err.message || 'Could not update memory status.', true);
        }
      });

      const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        const ok = await onConfirm(`Delete "${mem.title || 'this memory'}" permanently?`);
        if (!ok) return;
        try {
          await onDeleteMemory(mem.id);
        } catch (err) {
          showToast(err.message || 'Could not delete memory.', true);
        }
      });

      actBtns.append(previewBtn, editBtn, pubBtn, delBtn);
      actTd.appendChild(actBtns);

      tr.append(orderTd, summaryTd, statusTd, featTd, actTd);
      tbody.appendChild(tr);
    });
  };

  const init = () => {
    document.getElementById('add-memory-btn')?.addEventListener('click', () => openComposer(null));
    document.getElementById('mem-cancel-btn')?.addEventListener('click', closeComposer);
    document.getElementById('mem-add-path-btn')?.addEventListener('click', () => {
      draftImages.push({
        id: `path-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        url: '',
        alt: '',
      });
      renderDraftImagesGrid();
      const grid = document.getElementById('mem-images-preview-grid');
      const lastInput = grid?.querySelector('.mem-img-tile:last-child input[type="text"]');
      lastInput?.focus();
    });

    document.getElementById('mem-preview-btn')?.addEventListener('click', () => {
      try {
        const mem = buildPayload('draft');
        onPreviewMemory?.(mem);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('mem-save-draft-btn')?.addEventListener('click', async () => {
      try {
        const mem = buildPayload('draft');
        await onSaveMemory(mem);
        closeComposer();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.getElementById('mem-publish-btn')?.addEventListener('click', async () => {
      try {
        const mem = buildPayload('published');
        await onSaveMemory(mem);
        closeComposer();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.querySelectorAll('[data-mem-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        listFilter = btn.getAttribute('data-mem-filter') || 'all';
        document.querySelectorAll('[data-mem-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderTable();
      });
    });

    document.getElementById('add-memory-category-btn')?.addEventListener('click', async () => {
      const input = document.getElementById('new-memory-category-input');
      const cat = input?.value.trim() || '';
      if (!cat) return;
      const cats = getCategories();
      if (cats.includes(cat)) {
        showToast('Memory category already exists.', true);
        return;
      }
      try {
        await onSaveCategories([...cats, cat]);
        if (input) input.value = '';
        populateCategorySelect(cat);
        renderTable();
      } catch (err) {
        showToast(err.message || 'Could not add memory category.', true);
      }
    });
  };

  return { init, renderTable, openComposer, closeComposer };
}
