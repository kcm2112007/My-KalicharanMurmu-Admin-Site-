import { isSafeHttpOrRelativeUrl } from './dataService.js';

export const DEFAULT_MEMORY_CATEGORIES = [
  'Personal',
  'Education',
  'College Life',
  'Friends',
  'Travel',
  'Events',
  'Projects',
  'Achievements',
  'Special Moments',
];

function isPermittedMemoryImageUrl(url, allowBlob = false) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (allowBlob && trimmed.startsWith('blob:')) {
    return true;
  }
  return isSafeHttpOrRelativeUrl(trimmed);
}

export function normalizeMemoryImages(memory, { allowBlob = false } = {}) {
  const rawImages = Array.isArray(memory?.images) ? memory.images : [];
  const normalized = [];

  for (const entry of rawImages) {
    if (typeof entry === 'string' && isPermittedMemoryImageUrl(entry, allowBlob)) {
      normalized.push({
        url: entry.trim(),
        alt: memory?.altText || memory?.title || 'Memory photograph',
      });
    } else if (entry && typeof entry === 'object' && isPermittedMemoryImageUrl(entry.url, allowBlob)) {
      normalized.push({
        url: entry.url.trim(),
        alt: String(entry.alt || memory?.altText || memory?.title || 'Memory photograph').trim(),
      });
    }
  }

  const cover = isPermittedMemoryImageUrl(memory?.coverImage, allowBlob) ? memory.coverImage.trim() : '';
  if (cover) {
    const existingIndex = normalized.findIndex((img) => img.url === cover);
    if (existingIndex > 0) {
      const [coverItem] = normalized.splice(existingIndex, 1);
      normalized.unshift(coverItem);
    } else if (existingIndex === -1) {
      normalized.unshift({
        url: cover,
        alt: memory?.altText || memory?.title || 'Memory cover photograph',
      });
    }
  }

  return normalized;
}

export function getPublishedMemories(memoriesData) {
  const items = Array.isArray(memoriesData?.items) ? memoriesData.items : [];
  return items
    .filter((item) => item && item.status === 'published')
    .map((item) => {
      const images = normalizeMemoryImages(item, { allowBlob: false });
      const coverImage = images[0]?.url || '';
      return {
        id: String(item.id || ''),
        title: String(item.title || '').trim(),
        caption: String(item.caption || '').trim(),
        images,
        coverImage,
        memoryDate: String(item.memoryDate || '').trim(),
        publishedAt: String(item.publishedAt || '').trim(),
        location: String(item.location || '').trim(),
        category: String(item.category || '').trim(),
        tags: Array.isArray(item.tags) ? item.tags.map((t) => String(t).trim()).filter(Boolean) : [],
        featured: Boolean(item.featured),
        status: 'published',
        altText: String(item.altText || '').trim(),
        order: typeof item.order === 'number' ? item.order : 9999,
      };
    });
}

export function sortMemoriesChronologically(items, { featuredFirst = false } = {}) {
  return [...items].sort((a, b) => {
    if (featuredFirst && Boolean(a.featured) !== Boolean(b.featured)) {
      return a.featured ? -1 : 1;
    }
    const dateA = Date.parse(a.memoryDate || a.publishedAt || '') || 0;
    const dateB = Date.parse(b.memoryDate || b.publishedAt || '') || 0;
    if (dateB !== dateA) {
      return dateB - dateA;
    }
    return (a.order ?? 9999) - (b.order ?? 9999);
  });
}

export function getHomepagePreviewMemories(memoriesData, limit = 6) {
  const published = getPublishedMemories(memoriesData);
  return sortMemoriesChronologically(published, { featuredFirst: true }).slice(0, limit);
}

export function extractMemoryYear(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const match = dateStr.trim().match(/^(\d{4})/);
  return match ? match[1] : '';
}

export function extractMemoryFacets(publishedItems, configuredCategories = []) {
  const yearSet = new Set();
  const categorySet = new Set(Array.isArray(configuredCategories) ? configuredCategories.filter(Boolean) : []);
  const tagSet = new Set();

  for (const item of publishedItems) {
    const yr = extractMemoryYear(item.memoryDate || item.publishedAt);
    if (yr) yearSet.add(yr);
    if (item.category) categorySet.add(item.category);
    for (const tag of item.tags || []) {
      if (tag) tagSet.add(tag);
    }
  }

  return {
    years: Array.from(yearSet).sort((a, b) => Number(b) - Number(a)),
    categories: Array.from(categorySet),
    tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
  };
}

export function filterMemories(publishedItems, { category = 'All', year = 'All', tag = 'All', query = '' } = {}) {
  const needle = String(query || '').trim().toLowerCase();

  return publishedItems.filter((item) => {
    if (category && category !== 'All' && item.category !== category) {
      return false;
    }
    if (year && year !== 'All') {
      const itemYear = extractMemoryYear(item.memoryDate || item.publishedAt);
      if (itemYear !== year) return false;
    }
    if (tag && tag !== 'All') {
      if (!Array.isArray(item.tags) || !item.tags.includes(tag)) return false;
    }
    if (needle) {
      const haystack = [item.title, item.caption, item.location, item.category, ...(item.tags || [])]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });
}

export function paginateMemories(items, page = 1, pageSize = 9) {
  const safePage = Math.max(1, Number(page) || 1);
  const count = safePage * pageSize;
  const visibleItems = items.slice(0, count);
  return {
    visibleItems,
    total: items.length,
    showing: visibleItems.length,
    hasMore: visibleItems.length < items.length,
  };
}

export function formatMemoryDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const trimmed = dateStr.trim();
  const parsed = new Date(trimmed.length === 10 ? `${trimmed}T00:00:00` : trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
