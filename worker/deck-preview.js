import { isCatalogSha, pinnedCardUrl, repoUrl } from '../shared/cards-source.js';
import { DEFAULT_THEME_COLOR, computeDeckSummary, isHexColor } from '../shared/deck-theme.js';
import { modeLabel } from '../shared/modes.js';

const FALLBACK_ICON_PATH = '/icons/icon-512.png';
const PREVIEW_WIDTH = 1200;
const PREVIEW_HEIGHT = 630;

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

function customPreviewUrl(deck, origin) {
  const isPng = deck?.previewType === 'image/png';
  const ext = isPng ? 'png' : 'jpg';
  const type = isPng ? 'image/png' : 'image/jpeg';

  if (deck?.shareToken && Number.isSafeInteger(deck?.previewRevision) && deck.previewRevision >= 1) {
    const versionTag = deck.previewUpdatedAt
      ? `${deck.previewRevision}-${deck.previewUpdatedAt}`
      : String(deck.previewRevision);
    try {
      const url = new URL(`/og/share/${deck.shareToken}.${ext}?v=${encodeURIComponent(versionTag)}`, origin);
      return url.protocol === 'https:' || url.protocol === 'http:' ? { url: url.href, type } : null;
    } catch {
      return null;
    }
  }

  if (typeof deck?.sharePreviewId === 'string' && /^[a-f0-9]{24}$/.test(deck.sharePreviewId)) {
    try {
      const url = new URL(`/og/card/${deck.sharePreviewId}.${ext}`, origin);
      return url.protocol === 'https:' || url.protocol === 'http:' ? { url: url.href, type } : null;
    } catch {
      return null;
    }
  }

  return null;
}

function renderMetaTags({
  canonical,
  title,
  ogTitle,
  description,
  imageUrl,
  imageAlt,
  themeColor,
  cardType,
  imageWidth,
  imageHeight,
  imageType,
}) {
  const resolvedTheme = isHexColor(themeColor) ? themeColor : DEFAULT_THEME_COLOR;
  const resolvedOgTitle = ogTitle || title;
  const resolvedCardType = cardType || 'summary';
  const tags = [
    `<link rel="canonical" href="${escapeAttr(canonical)}">`,
    `<meta name="theme-color" content="${escapeAttr(resolvedTheme)}">`,
    `<meta property="og:site_name" content="Lifestitchr Atlas">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeAttr(canonical)}">`,
    `<meta property="og:title" content="${escapeAttr(resolvedOgTitle)}">`,
    `<meta property="og:description" content="${escapeAttr(description)}">`,
    `<meta name="twitter:card" content="${escapeAttr(resolvedCardType)}">`,
    `<meta name="twitter:title" content="${escapeAttr(resolvedOgTitle)}">`,
    `<meta name="twitter:description" content="${escapeAttr(description)}">`,
  ];
  if (imageUrl) {
    tags.push(`<meta property="og:image" content="${escapeAttr(imageUrl)}">`);
    if (imageType) tags.push(`<meta property="og:image:type" content="${escapeAttr(imageType)}">`);
    if (imageWidth) tags.push(`<meta property="og:image:width" content="${escapeAttr(imageWidth)}">`);
    if (imageHeight) tags.push(`<meta property="og:image:height" content="${escapeAttr(imageHeight)}">`);
    if (imageAlt) tags.push(`<meta property="og:image:alt" content="${escapeAttr(imageAlt)}">`);
    tags.push(`<meta name="twitter:image" content="${escapeAttr(imageUrl)}">`);
  }
  return tags.join('');
}

export function buildDeckPreviewMeta(deck, origin, pathname) {
  const title = deck ? `${deck.name} · Lifestitchr Atlas` : 'Shared deck · Lifestitchr Atlas';
  const ogTitle = deck ? (deck.name || 'Shared deck') : 'Shared deck';
  const themeColor = isHexColor(deck?.previewThemeColor)
    ? deck.previewThemeColor
    : (deck ? computeDeckSummary(deck).themeColor : DEFAULT_THEME_COLOR);

  let description = 'This deck link is unavailable.';
  if (deck) {
    const custom = (deck.description || '').replace(/\s+/g, ' ').trim();
    const modeName = modeLabel(deck.mode) || 'Constructed';
    const counts = deck.contents
      ? `${totalCards(deck.contents.main)} main, ${totalCards(deck.contents.resource)} resource`
      : deck.counts
        ? `${Number(deck.counts.main || 0)} main, ${Number(deck.counts.resource || 0)} resource`
        : '';
    const summary = [modeName, counts, deck.author ? `By ${deck.author}` : ''].filter(Boolean).join(' · ');
    if (custom) {
      description = [deck.author ? `By ${deck.author}` : '', modeName, counts, custom].filter(Boolean).join(' · ').slice(0, 200);
    } else if (summary) {
      description = summary.slice(0, 200);
    } else {
      description = 'View this deck in Lifestitchr Atlas.';
    }
  }

  const customPreview = deck ? customPreviewUrl(deck, origin) : null;
  let imageUrl = null;
  let imageAlt = null;
  let cardType = 'summary';
  let imageWidth = null;
  let imageHeight = null;
  let imageType = null;

  if (customPreview) {
    imageUrl = customPreview.url;
    imageType = customPreview.type;
    imageWidth = PREVIEW_WIDTH;
    imageHeight = PREVIEW_HEIGHT;
    imageAlt = `${deck.name || 'Shared deck'} deck preview`;
    cardType = 'summary_large_image';
  } else {
    const coverPath = deck ? (deck.cover || firstCardPath(deck.contents)) : null;
    const rawImage = deck ? (deck.imageUrl || cardImageUrl(coverPath, deck.catalogSha) || FALLBACK_ICON_PATH) : null;
    imageUrl = resolveAbsoluteImageUrl(rawImage, origin);
    imageAlt = imageUrl && deck ? `${deck.name || 'Shared deck'} artwork` : null;
  }

  const canonical = new URL(pathname, origin).href;
  return {
    title,
    ogTitle,
    description,
    canonical,
    themeColor,
    cardType,
    imageUrl,
    imageAlt,
    tagsHtml: renderMetaTags({
      canonical,
      title,
      ogTitle,
      description,
      imageUrl,
      imageAlt,
      themeColor,
      cardType,
      imageWidth,
      imageHeight,
      imageType,
    }),
  };
}

export function buildEventPreviewMeta(event, origin, pathname) {
  const canonical = new URL(pathname, origin).href;
  const themeColor = DEFAULT_THEME_COLOR;
  const cardType = 'summary';

  if (event?.isIndex) {
    const title = 'Tournaments · Lifestitchr Atlas';
    const ogTitle = 'Tournaments';
    const description = 'Browse and join Lifestitchr Atlas tournaments.';
    const imageUrl = resolveAbsoluteImageUrl(FALLBACK_ICON_PATH, origin);
    const imageAlt = 'Lifestitchr Atlas';
    return {
      title,
      ogTitle,
      description,
      canonical,
      themeColor,
      cardType,
      imageUrl,
      imageAlt,
      tagsHtml: renderMetaTags({ canonical, title, ogTitle, description, imageUrl, imageAlt, themeColor, cardType }),
    };
  }
  if (!event) {
    const title = 'Tournament · Lifestitchr Atlas';
    const ogTitle = 'Tournament';
    const description = 'This tournament link is unavailable.';
    return {
      title,
      ogTitle,
      description,
      canonical,
      themeColor,
      cardType,
      imageUrl: null,
      imageAlt: null,
      tagsHtml: renderMetaTags({ canonical, title, ogTitle, description, imageUrl: null, imageAlt: null, themeColor, cardType }),
    };
  }

  const title = `${event.title} · Lifestitchr Atlas`;
  const ogTitle = event.title || 'Tournament';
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
    ogTitle,
    description,
    canonical,
    themeColor,
    cardType,
    imageUrl,
    imageAlt,
    tagsHtml: renderMetaTags({ canonical, title, ogTitle, description, imageUrl, imageAlt, themeColor, cardType }),
  };
}

function applyPreviewMeta(html, meta) {
  if (typeof HTMLRewriter === 'undefined') return html;
  return new HTMLRewriter()
    .on('meta[name="theme-color"]', { element(element) { element.remove(); } })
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
