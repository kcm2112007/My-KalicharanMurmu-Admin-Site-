import { resolveAssetUrl } from './dataService.js';

export const DEFAULT_PLATFORM_CATEGORIES = [
  'Social Media',
  'Professional Networks',
  'My Websites',
  'Online Stores',
  'Content Platforms',
  'Other',
];

export const PLATFORM_ICON_OPTIONS = [
  { key: 'globe', label: 'Website / Globe' },
  { key: 'github', label: 'GitHub' },
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'youtube', label: 'YouTube' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'x', label: 'X / Twitter' },
  { key: 'amazon', label: 'Amazon / Storefront' },
  { key: 'store', label: 'Online Store' },
  { key: 'blog', label: 'Blog / Article' },
  { key: 'portfolio', label: 'Portfolio' },
];

export function isStrictExternalWebUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function inferIconKey(platformName = '', url = '') {
  const hay = `${platformName} ${url}`.toLowerCase();
  if (hay.includes('github')) return 'github';
  if (hay.includes('linkedin')) return 'linkedin';
  if (hay.includes('instagram')) return 'instagram';
  if (hay.includes('youtube') || hay.includes('youtu.be')) return 'youtube';
  if (hay.includes('facebook') || hay.includes('fb.com')) return 'facebook';
  if (hay.includes('twitter') || hay.includes('x.com') || /^x\b/.test(platformName.trim().toLowerCase())) return 'x';
  if (hay.includes('amazon') || hay.includes('amzn')) return 'amazon';
  if (hay.includes('store') || hay.includes('shop') || hay.includes('affiliate')) return 'store';
  if (hay.includes('blog') || hay.includes('medium') || hay.includes('substack') || hay.includes('hashnode')) return 'blog';
  if (hay.includes('portfolio')) return 'portfolio';
  return 'globe';
}

export function normalizeDigitalPresenceItem(item, index = 0) {
  const platformName = String(item?.platformName || item?.label || '').trim();
  const displayTitle = String(item?.displayTitle || platformName).trim();
  const url = String(item?.url || '').trim();
  const logoUrl = String(item?.logoUrl || '').trim();
  const description = String(item?.description || '').trim();
  const category = String(item?.category || 'Other').trim() || 'Other';
  const iconKey = String(item?.iconKey || inferIconKey(platformName, url)).trim() || 'globe';

  return {
    id: String(item?.id || `dp-${index}`),
    platformName,
    displayTitle,
    url,
    logoUrl,
    description,
    category,
    iconKey,
    order: typeof item?.order === 'number' ? item.order : index + 1,
    featured: Boolean(item?.featured),
    visible: item?.visible !== false,
  };
}

export function getVisibleDigitalPlatforms(data) {
  const rawItems = Array.isArray(data?.items) ? data.items : [];
  return rawItems
    .map((item, idx) => normalizeDigitalPresenceItem(item, idx))
    .filter((item) => item.visible && item.platformName && isStrictExternalWebUrl(item.url))
    .sort((a, b) => {
      if (Boolean(a.featured) !== Boolean(b.featured)) {
        return a.featured ? -1 : 1;
      }
      return (a.order ?? 9999) - (b.order ?? 9999);
    });
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

export function createPlatformSvgIcon(iconKey = 'globe') {
  const svg = svgEl('svg', {
    width: '20',
    height: '20',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.75',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });

  switch (iconKey) {
    case 'github':
      svg.appendChild(
        svgEl('path', {
          d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4',
        })
      );
      svg.appendChild(svgEl('path', { d: 'M9 18c-4.51 2-5-2-7-2' }));
      break;
    case 'linkedin':
      svg.appendChild(svgEl('path', { d: 'M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6z' }));
      svg.appendChild(svgEl('rect', { width: '4', height: '12', x: '2', y: '9' }));
      svg.appendChild(svgEl('circle', { cx: '4', cy: '4', r: '2' }));
      break;
    case 'instagram':
      svg.appendChild(svgEl('rect', { width: '20', height: '20', x: '2', y: '2', rx: '5', ry: '5' }));
      svg.appendChild(svgEl('path', { d: 'M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z' }));
      svg.appendChild(svgEl('line', { x1: '17.5', x2: '17.51', y1: '6.5', y2: '6.5' }));
      break;
    case 'youtube':
      svg.appendChild(
        svgEl('path', {
          d: 'M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17',
        })
      );
      svg.appendChild(svgEl('polygon', { points: '10 15 15 12 10 9 10 15' }));
      break;
    case 'facebook':
      svg.appendChild(svgEl('path', { d: 'M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z' }));
      break;
    case 'x':
      svg.appendChild(svgEl('path', { d: 'M4 4l11.73 16h4.27L8.27 4H4z' }));
      svg.appendChild(svgEl('path', { d: 'M4 20l6.76-6.76M13.24 10.76L20 4' }));
      break;
    case 'amazon':
    case 'store':
      svg.appendChild(svgEl('path', { d: 'M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z' }));
      svg.appendChild(svgEl('line', { x1: '3', x2: '21', y1: '6', y2: '6' }));
      svg.appendChild(svgEl('path', { d: 'M16 10a4 4 0 0 1-8 0' }));
      break;
    case 'blog':
      svg.appendChild(svgEl('path', { d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20' }));
      svg.appendChild(svgEl('line', { x1: '8', x2: '16', y1: '7', y2: '7' }));
      svg.appendChild(svgEl('line', { x1: '8', x2: '14', y1: '11', y2: '11' }));
      break;
    case 'portfolio':
      svg.appendChild(svgEl('rect', { width: '20', height: '14', x: '2', y: '7', rx: '2', ry: '2' }));
      svg.appendChild(svgEl('path', { d: 'M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16' }));
      break;
    default:
      svg.appendChild(svgEl('circle', { cx: '12', cy: '12', r: '10' }));
      svg.appendChild(svgEl('line', { x1: '2', x2: '22', y1: '12', y2: '12' }));
      svg.appendChild(svgEl('path', { d: 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z' }));
      break;
  }

  return svg;
}

export function buildPlatformIconContainer(item, rootPrefix = '.') {
  const wrap = document.createElement('div');
  wrap.className = 'dp-icon-frame';

  const resolvedLogo = item.logoUrl ? resolveAssetUrl(item.logoUrl, rootPrefix) : '';
  const fallbackIcon = createPlatformSvgIcon(item.iconKey || inferIconKey(item.platformName, item.url));

  if (resolvedLogo) {
    const img = document.createElement('img');
    img.src = resolvedLogo;
    img.alt = `${item.displayTitle || item.platformName} logo`;
    img.className = 'dp-logo-img';
    img.loading = 'lazy';
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.onerror = () => {
      img.remove();
      wrap.appendChild(fallbackIcon);
    };
    wrap.appendChild(img);
  } else {
    wrap.appendChild(fallbackIcon);
  }

  return wrap;
}
