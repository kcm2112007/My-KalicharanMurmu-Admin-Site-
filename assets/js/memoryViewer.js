import { resolveAssetUrl } from './dataService.js';
import { formatMemoryDate, normalizeMemoryImages } from './memoriesService.js';

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

export function buildMemoryCard(memory, { rootPrefix = '.', onOpen } = {}) {
  const card = createEl('article', 'memory-card');
  const images = normalizeMemoryImages(memory);
  const cover = images[0];

  const trigger = createEl('button', 'memory-card-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-label', memory.title ? `Open memory: ${memory.title}` : 'Open memory details');
  trigger.addEventListener('click', () => onOpen?.(memory));

  if (cover) {
    const mediaWrap = createEl('div', 'memory-card-media');
    const img = document.createElement('img');
    const resolvedSrc = cover.url.startsWith('blob:') ? cover.url : resolveAssetUrl(cover.url, rootPrefix);
    img.src = resolvedSrc;
    img.alt = cover.alt || memory.altText || memory.title || 'Memory photograph';
    img.loading = 'lazy';
    img.className = 'memory-card-img';
    img.setAttribute('referrerpolicy', 'no-referrer');

    const fallback = createEl('div', 'image-fallback memory-fallback');
    fallback.hidden = true;
    fallback.appendChild(createEl('span', 'fallback-caption', memory.title || 'Memory Photo'));

    img.onerror = () => {
      img.hidden = true;
      fallback.hidden = false;
    };

    mediaWrap.append(img, fallback);
    if (images.length > 1) {
      mediaWrap.appendChild(createEl('span', 'memory-photo-count', `${images.length} photos`));
    }
    trigger.appendChild(mediaWrap);
  }

  const body = createEl('div', 'memory-card-body');
  const topMeta = [formatMemoryDate(memory.memoryDate), memory.location].filter(Boolean);
  if (topMeta.length > 0) {
    body.appendChild(createEl('p', 'memory-meta', topMeta.join(' · ')));
  }

  if (memory.title) {
    body.appendChild(createEl('h3', 'memory-title', memory.title));
  }

  if (memory.caption) {
    body.appendChild(createEl('p', 'memory-caption', memory.caption));
  }

  const footerMeta = [];
  if (memory.category) footerMeta.push(memory.category);
  if (Array.isArray(memory.tags) && memory.tags.length > 0) {
    footerMeta.push(memory.tags.map((t) => `#${t}`).join(' '));
  }
  if (footerMeta.length > 0) {
    body.appendChild(createEl('p', 'memory-submeta', footerMeta.join(' · ')));
  }

  trigger.appendChild(body);
  card.appendChild(trigger);
  return card;
}

export function initMemoryViewer({ rootPrefix = '.', allowBlob = false } = {}) {
  const modal = document.getElementById('memory-viewer-modal');
  const backdrop = document.getElementById('mv-backdrop');
  const closeBtn = document.getElementById('mv-close');
  const fullscreenBtn = document.getElementById('mv-fullscreen');
  const prevBtn = document.getElementById('mv-prev');
  const nextBtn = document.getElementById('mv-next');
  const stage = document.getElementById('mv-stage');
  const imgEl = document.getElementById('mv-image');
  const fallbackEl = document.getElementById('mv-fallback');
  const counterEl = document.getElementById('mv-counter');
  const thumbsEl = document.getElementById('mv-thumbs');
  const titleEl = document.getElementById('mv-title');
  const metaEl = document.getElementById('mv-meta');
  const captionEl = document.getElementById('mv-caption');
  const tagsEl = document.getElementById('mv-tags');

  if (!modal || !imgEl || !stage) {
    return { openMemory: () => {}, close: () => {} };
  }

  let currentImages = [];
  let currentIndex = 0;
  let touchStartX = null;

  const resolveImg = (url) => (url.startsWith('blob:') ? url : resolveAssetUrl(url, rootPrefix));

  const renderSlide = () => {
    const total = currentImages.length;
    if (total === 0) {
      imgEl.hidden = true;
      if (fallbackEl) fallbackEl.hidden = false;
      if (counterEl) counterEl.textContent = '0 / 0';
      if (prevBtn) prevBtn.hidden = true;
      if (nextBtn) nextBtn.hidden = true;
      if (thumbsEl) thumbsEl.replaceChildren();
      return;
    }

    const active = currentImages[currentIndex];
    if (fallbackEl) fallbackEl.hidden = true;
    imgEl.hidden = false;
    imgEl.classList.add('is-switching');
    imgEl.src = resolveImg(active.url);
    imgEl.alt = active.alt || 'Memory photograph';

    window.setTimeout(() => imgEl.classList.remove('is-switching'), 160);

    if (counterEl) {
      counterEl.textContent = `${currentIndex + 1} / ${total}`;
      counterEl.hidden = total <= 1;
    }
    if (prevBtn) prevBtn.hidden = total <= 1;
    if (nextBtn) nextBtn.hidden = total <= 1;

    if (thumbsEl) {
      thumbsEl.replaceChildren();
      thumbsEl.hidden = total <= 1;
      if (total > 1) {
        currentImages.forEach((item, idx) => {
          const thumbBtn = createEl('button', `mv-thumb-btn${idx === currentIndex ? ' is-active' : ''}`);
          thumbBtn.type = 'button';
          thumbBtn.setAttribute('aria-label', `View photo ${idx + 1} of ${total}`);
          const tImg = document.createElement('img');
          tImg.src = resolveImg(item.url);
          tImg.alt = '';
          tImg.setAttribute('referrerpolicy', 'no-referrer');
          thumbBtn.appendChild(tImg);
          thumbBtn.addEventListener('click', () => {
            currentIndex = idx;
            renderSlide();
          });
          thumbsEl.appendChild(thumbBtn);
        });
      }
    }
  };

  imgEl.onerror = () => {
    imgEl.hidden = true;
    if (fallbackEl) fallbackEl.hidden = false;
  };

  const showPrev = () => {
    if (currentImages.length <= 1) return;
    currentIndex = (currentIndex - 1 + currentImages.length) % currentImages.length;
    renderSlide();
  };

  const showNext = () => {
    if (currentImages.length <= 1) return;
    currentIndex = (currentIndex + 1) % currentImages.length;
    renderSlide();
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stage.requestFullscreen) {
        await stage.requestFullscreen();
      }
    } catch {
      // Fullscreen may be restricted in sandboxed frames
    }
  };

  const close = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    modal.hidden = true;
    document.body.style.overflow = '';
  };

  prevBtn?.addEventListener('click', showPrev);
  nextBtn?.addEventListener('click', showNext);
  closeBtn?.addEventListener('click', close);
  backdrop?.addEventListener('click', close);
  fullscreenBtn?.addEventListener('click', toggleFullscreen);

  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches && e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
      }
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX === null || !e.changedTouches || e.changedTouches.length === 0) return;
      const deltaX = e.changedTouches[0].clientX - touchStartX;
      touchStartX = null;
      if (Math.abs(deltaX) >= 40) {
        if (deltaX < 0) showNext();
        else showPrev();
      }
    },
    { passive: true }
  );

  document.addEventListener('keydown', (e) => {
    if (modal.hidden) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') showPrev();
    else if (e.key === 'ArrowRight') showNext();
    else if (e.key.toLowerCase() === 'f') toggleFullscreen();
  });

  const openMemory = (memory, startIndex = 0) => {
    currentImages = normalizeMemoryImages(memory, { allowBlob });
    currentIndex = Math.max(0, Math.min(startIndex, Math.max(0, currentImages.length - 1)));

    if (titleEl) titleEl.textContent = memory.title || 'Memory Moment';

    const metaParts = [];
    if (memory.memoryDate) metaParts.push(formatMemoryDate(memory.memoryDate));
    if (memory.location) metaParts.push(memory.location);
    if (memory.category) metaParts.push(memory.category);
    if (memory.publishedAt) metaParts.push(`Published ${formatMemoryDate(memory.publishedAt)}`);
    if (metaEl) metaEl.textContent = metaParts.join(' · ');

    if (captionEl) captionEl.textContent = memory.caption || '';

    if (tagsEl) {
      const tags = Array.isArray(memory.tags) ? memory.tags.filter(Boolean) : [];
      tagsEl.textContent = tags.length > 0 ? tags.map((t) => `#${t}`).join('  ') : '';
      tagsEl.hidden = tags.length === 0;
    }

    renderSlide();
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  };

  return { openMemory, close, showNext, showPrev };
}
