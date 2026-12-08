import { isSafeHttpOrRelativeUrl } from './dataService.js';

export const DEFAULT_JOURNAL_CATEGORIES = [
  'Articles',
  'Learning Notes',
  'Project Updates',
  'Reflections',
  'Technology',
];

export function estimateReadingTime(content = '') {
  const words = String(content || '').trim().split(/\s+/).filter(Boolean).length;
  const mins = Math.max(1, Math.ceil(words / 200));
  return `${mins} min read`;
}

export function slugifyTitle(title = '') {
  const slug = String(title || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return slug || `entry-${Date.now()}`;
}

export function normalizeJournalEntry(entry, index = 0) {
  const title = String(entry?.title || 'Untitled Note').trim();
  const content = String(entry?.content || '').trim();
  const excerpt = String(entry?.excerpt || content.slice(0, 180)).trim();
  const coverImage = isSafeHttpOrRelativeUrl(entry?.coverImage) ? entry.coverImage.trim() : '';
  return {
    id: String(entry?.id || `journal-${index}`),
    title,
    slug: String(entry?.slug || slugifyTitle(title)).toLowerCase(),
    excerpt,
    content,
    category: String(entry?.category || 'Articles').trim() || 'Articles',
    tags: Array.isArray(entry?.tags) ? entry.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    coverImage,
    readingTime: String(entry?.readingTime || estimateReadingTime(content)),
    publishedAt: String(entry?.publishedAt || ''),
    featured: Boolean(entry?.featured),
    status: entry?.status === 'published' ? 'published' : 'draft',
    order: typeof entry?.order === 'number' ? entry.order : index + 1,
  };
}

export function getPublishedJournalEntries(journalData) {
  const items = Array.isArray(journalData?.items) ? journalData.items : [];
  return items
    .map((entry, idx) => normalizeJournalEntry(entry, idx))
    .filter((entry) => entry.status === 'published' && entry.title && entry.content);
}

export function sortJournalChronologically(entries) {
  return [...entries].sort((a, b) => {
    if (Boolean(a.featured) !== Boolean(b.featured)) {
      return a.featured ? -1 : 1;
    }
    const da = Date.parse(a.publishedAt || '') || 0;
    const db = Date.parse(b.publishedAt || '') || 0;
    if (db !== da) return db - da;
    return (a.order ?? 999) - (b.order ?? 999);
  });
}

export function formatJournalDate(dateStr) {
  if (!dateStr) return 'Recent';
  const parsed = Date.parse(dateStr);
  if (Number.isNaN(parsed)) return dateStr;
  return new Date(parsed).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function extractJournalCategories(entries, configuredCategories = []) {
  const set = new Set(configuredCategories.filter(Boolean));
  for (const e of entries) {
    if (e.category) set.add(e.category);
  }
  return Array.from(set);
}

/**
 * Safely renders lightweight markdown blocks (headings, bullets, fenced code,
 * and paragraphs) strictly using safe DOM node creation and textContent.
 */
export function renderArticleContentInto(container, content = '') {
  if (!container) return;
  container.replaceChildren();
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');

  let inCode = false;
  let codeLines = [];
  let listEl = null;

  const flushList = () => {
    if (listEl) {
      container.appendChild(listEl);
      listEl = null;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      flushList();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.appendChild(code);
        container.appendChild(pre);
        inCode = false;
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      flushList();
      continue;
    }

    if (trimmed.startsWith('### ')) {
      flushList();
      const h3 = document.createElement('h3');
      h3.textContent = trimmed.slice(4);
      container.appendChild(h3);
    } else if (trimmed.startsWith('## ')) {
      flushList();
      const h2 = document.createElement('h2');
      h2.textContent = trimmed.slice(3);
      container.appendChild(h2);
    } else if (trimmed.startsWith('# ')) {
      flushList();
      const h2 = document.createElement('h2');
      h2.textContent = trimmed.slice(2);
      container.appendChild(h2);
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      if (!listEl) {
        listEl = document.createElement('ul');
      }
      const li = document.createElement('li');
      li.textContent = trimmed.slice(2);
      listEl.appendChild(li);
    } else {
      flushList();
      const p = document.createElement('p');
      p.textContent = trimmed;
      container.appendChild(p);
    }
  }

  flushList();
  if (inCode && codeLines.length > 0) {
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = codeLines.join('\n');
    pre.appendChild(code);
    container.appendChild(pre);
  }
}

