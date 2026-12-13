import { modeLabel } from '../shared/modes.js';

const totalCards = section => Object.values(section || {}).reduce((sum, n) => sum + Number(n || 0), 0);

const escapeAttr = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

export function deckPreview(html, deck, origin, pathname) {
  if (typeof HTMLRewriter === 'undefined') return html;
  const title = deck ? `${deck.name} · Lifestitchr Atlas` : 'Shared deck · Lifestitchr Atlas';
  let description = 'This deck link is unavailable.';
  if (deck) {
    const custom = (deck.description || '').replace(/\s+/g, ' ').trim();
    if (custom) {
      description = custom.slice(0, 200);
    } else if (deck.contents) {
      const modeName = modeLabel(deck.mode) || 'Constructed';
      description = `${modeName} · ${totalCards(deck.contents.main)} main, ${totalCards(deck.contents.resource)} resource`;
    } else {
      description = 'View this deck in Lifestitchr Atlas.';
    }
  }
  const canonical = new URL(pathname, origin).href;
  return new HTMLRewriter()
    .on('title', { element(element) { element.setInnerContent(title); } })
    .on('head', {
      element(element) {
        element.append(
          `<link rel="canonical" href="${escapeAttr(canonical)}">`
          + `<meta property="og:url" content="${escapeAttr(canonical)}">`
          + `<meta property="og:title" content="${escapeAttr(title)}">`
          + `<meta property="og:description" content="${escapeAttr(description)}">`,
          { html: true },
        );
      },
    })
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
