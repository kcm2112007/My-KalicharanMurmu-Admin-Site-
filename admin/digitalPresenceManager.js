import { resolveAssetUrl } from '../assets/js/dataService.js';
import {
  DEFAULT_PLATFORM_CATEGORIES,
  PLATFORM_ICON_OPTIONS,
  buildPlatformIconContainer,
  inferIconKey,
  isStrictExternalWebUrl,
  normalizeDigitalPresenceItem,
} from '../assets/js/digitalPresenceService.js';
import { probeImageLoadable, validateImageReference } from './imageReferenceHelper.js';

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

export function createDigitalPresenceManager({
  getDigitalPresenceState,
  onSaveAll,
  onConfirm,
  showToast,
}) {
  let editingId = null;
  let userPickedIcon = false;

  const getData = () => {
    const raw = getDigitalPresenceState();
    const categories =
      Array.isArray(raw?.categories) && raw.categories.length > 0
        ? raw.categories
        : [...DEFAULT_PLATFORM_CATEGORIES];
    const items = Array.isArray(raw?.items)
      ? raw.items.map((item, idx) => normalizeDigitalPresenceItem(item, idx))
      : [];
    return { categories, items };
  };

  const populateCategorySelect = (selected = 'My Websites') => {
    const select = document.getElementById('dp-category');
    if (!select) return;
    const { categories } = getData();
    select.replaceChildren();
    const merged = selected && !categories.includes(selected) ? [...categories, selected] : categories;
    for (const cat of merged) {
      const opt = createEl('option', '', cat);
      opt.value = cat;
      opt.selected = cat === selected;
      select.appendChild(opt);
    }
  };

  const populateIconSelect = (selected = 'globe') => {
    const select = document.getElementById('dp-icon');
    if (!select) return;
    select.replaceChildren();
    for (const optDef of PLATFORM_ICON_OPTIONS) {
      const opt = createEl('option', '', optDef.label);
      opt.value = optDef.key;
      opt.selected = optDef.key === selected;
      select.appendChild(opt);
    }
  };

  let lastValidLogoSrc = '';

  const setLogoStatus = (message = '', tone = 'info') => {
    const el = document.getElementById('dp-logo-status');
    if (!el) return;
    el.hidden = !message;
    el.textContent = message;
    el.className = `upload-status-text${tone === 'error' ? ' is-error' : tone === 'success' ? ' is-success' : ''}`;
  };

  const updateLogoPreviewBox = (logoUrl) => {
    const img = document.getElementById('dp-logo-preview');
    const clearBtn = document.getElementById('dp-logo-clear-btn');
    const trimmed = String(logoUrl || '').trim();
    const check = validateImageReference(trimmed, { allowEmpty: true });
    if (img) {
      if (check.valid && check.normalized) {
        const resolved = resolveAssetUrl(check.normalized, '..');
        img.src = resolved;
        img.hidden = false;
        lastValidLogoSrc = resolved;
      } else if (!trimmed) {
        img.removeAttribute('src');
        img.hidden = true;
        lastValidLogoSrc = '';
      }
    }
    if (clearBtn) clearBtn.hidden = !trimmed;
  };

  const readComposerValues = () => {
    const platformName = document.getElementById('dp-name')?.value.trim() || '';
    const displayTitle = document.getElementById('dp-display-title')?.value.trim() || '';
    const url = document.getElementById('dp-url')?.value.trim() || '';
    const category = document.getElementById('dp-category')?.value.trim() || 'Other';
    const iconKey = document.getElementById('dp-icon')?.value.trim() || inferIconKey(platformName, url);
    const logoUrl = document.getElementById('dp-logo-url')?.value.trim() || '';
    const description = document.getElementById('dp-description')?.value.trim() || '';
    const featured = Boolean(document.getElementById('dp-featured')?.checked);
    const visible = Boolean(document.getElementById('dp-visible')?.checked);

    return {
      platformName,
      displayTitle: displayTitle || platformName,
      url,
      category,
      iconKey,
      logoUrl,
      description,
      featured,
      visible,
    };
  };

  const renderLivePreview = () => {
    const previewBox = document.getElementById('dp-live-preview');
    if (!previewBox) return;

    const draft = readComposerValues();
    previewBox.replaceChildren();

    if (!draft.platformName && !draft.url) {
      previewBox.appendChild(
        createEl(
          'p',
          'field-hint',
          'Enter a platform name and valid https:// URL above to preview how this row appears publicly.'
        )
      );
      return;
    }

    if (!draft.visible) {
      previewBox.appendChild(createEl('p', 'field-hint', 'Marked Hidden — omitted from public Digital Presence.'));
      return;
    }

    const row = createEl('div', 'dp-row dp-row-preview');
    const main = createEl('div', 'dp-row-main');
    main.appendChild(buildPlatformIconContainer(draft, '..'));

    const textCol = createEl('div', 'dp-row-text');
    const metaParts = [draft.category];
    if (draft.featured) metaParts.push('Featured');
    if (draft.displayTitle && draft.platformName && draft.displayTitle !== draft.platformName) {
      metaParts.unshift(draft.platformName);
    }
    textCol.appendChild(createEl('p', 'dp-meta', metaParts.filter(Boolean).join(' · ')));
    textCol.appendChild(createEl('h3', 'dp-title', draft.displayTitle || draft.platformName));
    if (draft.description) {
      textCol.appendChild(createEl('p', 'dp-desc', draft.description));
    }
    main.appendChild(textCol);

    if (isStrictExternalWebUrl(draft.url)) {
      const link = createEl('a', 'dp-visit-link', 'Visit Website ↗');
      link.href = draft.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(main, link);
    } else {
      row.append(main, createEl('span', 'field-hint', 'Requires valid http(s) URL'));
    }

    previewBox.appendChild(row);
  };

  const openComposer = (existing = null) => {
    editingId = existing?.id || null;
    userPickedIcon = Boolean(existing?.iconKey);

    const listCard = document.getElementById('dp-list-card');
    const composerCard = document.getElementById('dp-composer-card');
    const heading = document.getElementById('dp-composer-heading');
    if (listCard) listCard.hidden = true;
    if (composerCard) composerCard.hidden = false;
    if (heading) heading.textContent = existing ? 'Edit Digital Platform' : 'Add Digital Platform';

    document.getElementById('dp-name').value = existing?.platformName || '';
    document.getElementById('dp-display-title').value = existing?.displayTitle || '';
    document.getElementById('dp-url').value = existing?.url || '';
    document.getElementById('dp-logo-url').value = existing?.logoUrl || '';
    document.getElementById('dp-description').value = existing?.description || '';
    document.getElementById('dp-featured').checked = Boolean(existing?.featured);
    document.getElementById('dp-visible').checked = existing ? existing.visible !== false : true;

    populateCategorySelect(existing?.category || 'My Websites');
    populateIconSelect(existing?.iconKey || 'globe');
    setLogoStatus('');
    updateLogoPreviewBox(existing?.logoUrl || '');
    renderLivePreview();
  };

  const closeComposer = () => {
    editingId = null;
    userPickedIcon = false;
    const listCard = document.getElementById('dp-list-card');
    const composerCard = document.getElementById('dp-composer-card');
    if (composerCard) composerCard.hidden = true;
    if (listCard) listCard.hidden = false;
  };

  const handleSave = async (e) => {
    e.preventDefault();
    const values = readComposerValues();
    if (!values.platformName) {
      showToast('Please enter the platform or website name.', true);
      return;
    }
    if (!isStrictExternalWebUrl(values.url)) {
      showToast('Please enter a valid http:// or https:// website URL.', true);
      return;
    }

    const logoCheck = validateImageReference(values.logoUrl, { allowEmpty: true });
    if (!logoCheck.valid) {
      showToast(logoCheck.error, true);
      return;
    }

    const data = getData();
    const sorted = [...data.items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    const existing = editingId ? sorted.find((i) => i.id === editingId) : null;

    const entry = {
      id: editingId || `dp-${Date.now().toString(36)}`,
      platformName: values.platformName,
      displayTitle: values.displayTitle || values.platformName,
      url: values.url,
      iconKey: values.iconKey || 'globe',
      logoUrl: logoCheck.normalized,
      description: values.description,
      category: values.category || 'Other',
      featured: values.featured,
      visible: values.visible,
      order: existing?.order || sorted.length + 1,
    };

    const nextItems = existing
      ? sorted.map((i) => (i.id === editingId ? entry : i))
      : [...sorted, entry];

    try {
      await onSaveAll({ categories: data.categories, items: nextItems });
      closeComposer();
    } catch (err) {
      showToast(err.message || 'Could not save digital platform.', true);
    }
  };

  const renderTable = () => {
    const data = getData();
    const sorted = [...data.items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

    const catList = document.getElementById('dp-categories-list');
    if (catList) {
      catList.replaceChildren();
      data.categories.forEach((cat) => {
        const chip = createEl('span', 'category-chip');
        chip.appendChild(createEl('span', '', cat));
        const rmBtn = createEl('button', '', '×');
        rmBtn.type = 'button';
        rmBtn.setAttribute('aria-label', `Remove category ${cat}`);
        rmBtn.addEventListener('click', async () => {
          if (data.categories.length <= 1) {
            showToast('Keep at least one category.', true);
            return;
          }
          try {
            await onSaveAll({ ...data, categories: data.categories.filter((c) => c !== cat) });
            renderTable();
          } catch (err) {
            showToast(err.message || 'Could not remove category.', true);
          }
        });
        chip.appendChild(rmBtn);
        catList.appendChild(chip);
      });
    }

    const tbody = document.getElementById('dp-tbody');
    const empty = document.getElementById('dp-admin-empty');
    if (!tbody || !empty) return;

    tbody.replaceChildren();
    empty.hidden = sorted.length > 0;

    sorted.forEach((item, index) => {
      const tr = document.createElement('tr');

      const orderTd = document.createElement('td');
      const upBtn = createEl('button', 'btn btn-ghost btn-sm', '↑');
      upBtn.type = 'button';
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', async () => {
        const next = [...sorted];
        const [moved] = next.splice(index, 1);
        next.splice(index - 1, 0, moved);
        try {
          await onSaveAll({ ...data, items: next.map((x, idx) => ({ ...x, order: idx + 1 })) });
        } catch (err) {
          showToast(err.message || 'Could not reorder platform.', true);
        }
      });

      const downBtn = createEl('button', 'btn btn-ghost btn-sm', '↓');
      downBtn.type = 'button';
      downBtn.disabled = index === sorted.length - 1;
      downBtn.addEventListener('click', async () => {
        const next = [...sorted];
        const [moved] = next.splice(index, 1);
        next.splice(index + 1, 0, moved);
        try {
          await onSaveAll({ ...data, items: next.map((x, idx) => ({ ...x, order: idx + 1 })) });
        } catch (err) {
          showToast(err.message || 'Could not reorder platform.', true);
        }
      });
      orderTd.append(upBtn, downBtn);

      const infoTd = document.createElement('td');
      const summary = createEl('div', 'dp-row-main');
      summary.appendChild(buildPlatformIconContainer(item, '..'));
      const textCol = createEl('div', '');
      textCol.appendChild(createEl('strong', '', item.displayTitle || item.platformName));
      textCol.appendChild(createEl('div', 'field-hint', `${item.category} · ${item.url}`));
      summary.appendChild(textCol);
      infoTd.appendChild(summary);

      const visTd = document.createElement('td');
      const visBtn = createEl(
        'button',
        'btn btn-secondary btn-sm',
        item.visible ? 'Public' : 'Hidden'
      );
      visBtn.type = 'button';
      visBtn.addEventListener('click', async () => {
        const nextItems = sorted.map((x) => (x.id === item.id ? { ...x, visible: !x.visible } : x));
        try {
          await onSaveAll({ ...data, items: nextItems });
        } catch (err) {
          showToast(err.message || 'Could not update visibility.', true);
        }
      });
      visTd.appendChild(visBtn);

      const featTd = document.createElement('td');
      const featBtn = createEl('button', 'btn btn-secondary btn-sm', item.featured ? 'Featured' : 'Standard');
      featBtn.type = 'button';
      featBtn.addEventListener('click', async () => {
        const nextItems = sorted.map((x) => (x.id === item.id ? { ...x, featured: !x.featured } : x));
        try {
          await onSaveAll({ ...data, items: nextItems });
        } catch (err) {
          showToast(err.message || 'Could not update featured status.', true);
        }
      });
      featTd.appendChild(featBtn);

      const actTd = document.createElement('td');
      const actBtns = createEl('div', 'table-actions');
      const editBtn = createEl('button', 'btn btn-secondary btn-sm', 'Edit');
      editBtn.type = 'button';
      editBtn.addEventListener('click', () => openComposer(item));

      const delBtn = createEl('button', 'btn btn-danger btn-sm', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        const ok = await onConfirm(`Delete platform "${item.displayTitle}"?`);
        if (!ok) return;
        try {
          await onSaveAll({ ...data, items: sorted.filter((x) => x.id !== item.id) });
        } catch (err) {
          showToast(err.message || 'Could not delete platform.', true);
        }
      });
      actBtns.append(editBtn, delBtn);
      actTd.appendChild(actBtns);

      tr.append(orderTd, infoTd, visTd, featTd, actTd);
      tbody.appendChild(tr);
    });
  };

  const init = () => {
    document.getElementById('add-dp-btn')?.addEventListener('click', () => openComposer(null));
    document.getElementById('dp-cancel-btn')?.addEventListener('click', closeComposer);
    document.getElementById('dp-composer-form')?.addEventListener('submit', handleSave);

    const validateBtn = document.getElementById('dp-logo-validate-btn');
    validateBtn?.addEventListener('click', async () => {
      const input = document.getElementById('dp-logo-url');
      const raw = input?.value.trim() || '';
      if (!raw) {
        setLogoStatus('Enter an HTTPS logo URL or ./assets/images/platforms/... path first.', 'error');
        return;
      }
      validateBtn.disabled = true;
      validateBtn.textContent = 'Checking...';
      try {
        const probe = await probeImageLoadable(raw, { rootPrefix: '..' });
        if (probe.ok) {
          if (input) input.value = probe.normalized;
          updateLogoPreviewBox(probe.normalized);
          renderLivePreview();
          setLogoStatus(
            probe.width && probe.height
              ? `Logo verified (${probe.width}×${probe.height}).`
              : 'Logo reference verified.',
            'success'
          );
          showToast('Platform logo verified.');
        } else {
          const img = document.getElementById('dp-logo-preview');
          if (lastValidLogoSrc && img) {
            img.src = lastValidLogoSrc;
            img.hidden = false;
          }
          setLogoStatus(`${probe.error} Existing preview preserved.`, 'error');
          showToast(probe.error || 'Logo validation failed.', true);
        }
      } finally {
        validateBtn.disabled = false;
        validateBtn.textContent = 'Validate';
      }
    });

    document.getElementById('dp-icon')?.addEventListener('change', () => {
      userPickedIcon = true;
      renderLivePreview();
    });

    const syncIconAndPreview = () => {
      if (!userPickedIcon) {
        const name = document.getElementById('dp-name')?.value || '';
        const url = document.getElementById('dp-url')?.value || '';
        const select = document.getElementById('dp-icon');
        if (select) select.value = inferIconKey(name, url);
      }
      renderLivePreview();
    };

    document.getElementById('dp-name')?.addEventListener('input', syncIconAndPreview);
    document.getElementById('dp-url')?.addEventListener('input', syncIconAndPreview);

    ['dp-display-title', 'dp-category', 'dp-description', 'dp-featured', 'dp-visible'].forEach((id) => {
      const el = document.getElementById(id);
      el?.addEventListener('input', renderLivePreview);
      el?.addEventListener('change', renderLivePreview);
    });

    document.getElementById('dp-logo-url')?.addEventListener('input', (e) => {
      setLogoStatus('');
      updateLogoPreviewBox(e.target.value);
      renderLivePreview();
    });

    document.getElementById('dp-logo-clear-btn')?.addEventListener('click', () => {
      const input = document.getElementById('dp-logo-url');
      if (input) input.value = '';
      lastValidLogoSrc = '';
      setLogoStatus('Custom logo removed; built-in icon will be used.');
      updateLogoPreviewBox('');
      renderLivePreview();
    });

    document.getElementById('dp-add-category-btn')?.addEventListener('click', async () => {
      const input = document.getElementById('dp-new-category-input');
      const cat = input?.value.trim() || '';
      if (!cat) return;
      const data = getData();
      if (data.categories.includes(cat)) {
        showToast('Category already exists.', true);
        return;
      }
      try {
        await onSaveAll({ ...data, categories: [...data.categories, cat] });
        if (input) input.value = '';
        populateCategorySelect(cat);
        renderTable();
      } catch (err) {
        showToast(err.message || 'Could not add category.', true);
      }
    });
  };

  return { init, renderTable, openComposer, closeComposer };
}
