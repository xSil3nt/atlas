import { isCatalogSha, pinnedCardUrl, repoUrl } from '../shared/cards-source.js';
import { modeLabel } from '../shared/modes.js';

const THEME_COLOR = '#6366f1';
const FALLBACK_ICON_PATH = '/icons/icon-512.png';

const totalCards = section => Object.values(section || {}).reduce((sum, n) => sum + Number(n || 0), 0);

const escapeAttr = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function resolveAbsoluteImageUrl(value, origin) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const resolved = new URL(value.trim(), origin);
    return resolved.protocol === 'https:' || resolved.protocol === 'http:' ? resolved.href : null;
  } catch {
    return null;
  }
}

function cardImageUrl(path, catalogSha) {
  if (typeof path !== 'string' || !path.trim()) return null;
  return isCatalogSha(catalogSha) ? pinnedCardUrl(catalogSha, path) : repoUrl(path);
}

function firstCardPath(contents) {
  return Object.keys(contents?.main || {})[0] || Object.keys(contents?.resource || {})[0] || null;
}

function renderMetaTags({ canonical, title, description, imageUrl, imageAlt }) {
  const tags = [
    `<link rel="canonical" href="${escapeAttr(canonical)}">`,
    `<meta name="theme-color" content="${THEME_COLOR}">`,
    `<meta property="og:site_name" content="Lifestitchr Atlas">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeAttr(canonical)}">`,
    `<meta property="og:title" content="${escapeAttr(title)}">`,
    `<meta property="og:description" content="${escapeAttr(description)}">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escapeAttr(title)}">`,
    `<meta name="twitter:description" content="${escapeAttr(description)}">`,
  ];
  if (imageUrl) {
    tags.push(`<meta property="og:image" content="${escapeAttr(imageUrl)}">`);
    if (imageAlt) tags.push(`<meta property="og:image:alt" content="${escapeAttr(imageAlt)}">`);
    tags.push(`<meta name="twitter:image" content="${escapeAttr(imageUrl)}">`);
  }
  return tags.join('');
}

export function buildDeckPreviewMeta(deck, origin, pathname) {
  const title = deck ? `${deck.name} · Lifestitchr Atlas` : 'Shared deck · Lifestitchr Atlas';
  let description = 'This deck link is unavailable.';
  if (deck) {
    const custom = (deck.description || '').replace(/\s+/g, ' ').trim();
    const modeName = modeLabel(deck.mode) || 'Constructed';
    const counts = deck.contents ? `${totalCards(deck.contents.main)} main, ${totalCards(deck.contents.resource)} resource` : '';
    const summary = [modeName, counts, deck.author ? `By ${deck.author}` : ''].filter(Boolean).join(' · ');
    if (custom) {
      description = (deck.author ? `By ${deck.author} · ${custom}` : custom).slice(0, 200);
    } else if (summary) {
      description = summary.slice(0, 200);
    } else {
      description = 'View this deck in Lifestitchr Atlas.';
    }
  }
  const coverPath = deck ? (deck.cover || firstCardPath(deck.contents)) : null;
  const rawImage = deck ? (deck.imageUrl || cardImageUrl(coverPath, deck.catalogSha) || FALLBACK_ICON_PATH) : null;
  const imageUrl = resolveAbsoluteImageUrl(rawImage, origin);
  const imageAlt = imageUrl && deck ? `${deck.name || 'Shared deck'} artwork` : null;
  const canonical = new URL(pathname, origin).href;
  return {
    title,
    description,
    canonical,
    imageUrl,
    imageAlt,
    tagsHtml: renderMetaTags({ canonical, title, description, imageUrl, imageAlt }),
  };
}

export function buildEventPreviewMeta(event, origin, pathname) {
  const canonical = new URL(pathname, origin).href;
  if (event?.isIndex) {
    const title = 'Tournaments · Lifestitchr Atlas';
    const description = 'Browse and join Lifestitchr Atlas tournaments.';
    const imageUrl = resolveAbsoluteImageUrl(FALLBACK_ICON_PATH, origin);
    const imageAlt = 'Lifestitchr Atlas';
    return {
      title,
      description,
      canonical,
      imageUrl,
      imageAlt,
      tagsHtml: renderMetaTags({ canonical, title, description, imageUrl, imageAlt }),
    };
  }
  if (!event) {
    const title = 'Tournament · Lifestitchr Atlas';
    const description = 'This tournament link is unavailable.';
    return {
      title,
      description,
      canonical,
      imageUrl: null,
      imageAlt: null,
      tagsHtml: renderMetaTags({ canonical, title, description, imageUrl: null, imageAlt: null }),
    };
  }

  const title = `${event.title} · Lifestitchr Atlas`;
  const statusText = ({ open: 'Signups open', live: 'Live', completed: 'Completed' })[event.status] || event.status;
  const modeText = event.mode === 'pack'
    ? `${modeLabel(event.mode)} (${event.packCount} packs)`
    : (modeLabel(event.mode) || 'Constructed');
  const playersText = event.playerCount != null
    ? `${event.playerCount} ${event.playerCount === 1 ? 'player' : 'players'}`
    : '';
  const detailText = event.status === 'completed' && event.championName
    ? `Champion: ${event.championName}`
    : (event.hostName ? `Host: ${event.hostName}` : '');
  const description = [modeText, statusText, playersText, detailText].filter(Boolean).join(' · ').slice(0, 200);

  const rawImage = event.imageUrl
    || cardImageUrl(event.championCardPath, event.catalogSha)
    || FALLBACK_ICON_PATH;
  const imageUrl = resolveAbsoluteImageUrl(rawImage, origin);
  const imageAlt = event.championCardPath ? `${event.championName || event.title} deck art` : event.title;
  return {
    title,
    description,
    canonical,
    imageUrl,
    imageAlt,
    tagsHtml: renderMetaTags({ canonical, title, description, imageUrl, imageAlt }),
  };
}

function applyPreviewMeta(html, meta) {
  if (typeof HTMLRewriter === 'undefined') return html;
  return new HTMLRewriter()
    .on('title', { element(element) { element.setInnerContent(meta.title); } })
    .on('head', { element(element) { element.append(meta.tagsHtml, { html: true }); } })
    .transform(new Response(html.body, {
      status: html.status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        'Referrer-Policy': 'no-referrer',
      },
    }));
}

export function deckPreview(html, deck, origin, pathname) {
  return applyPreviewMeta(html, buildDeckPreviewMeta(deck, origin, pathname));
}

export function eventPreview(html, event, origin, pathname) {
  return applyPreviewMeta(html, buildEventPreviewMeta(event, origin, pathname));
}
