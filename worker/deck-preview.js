const escapeAttr = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

export function deckPreview(html, deck, origin, pathname) {
  if (typeof HTMLRewriter === 'undefined') return html;
  const title = deck ? deck.name + ' · Lifestitchr Atlas' : 'Shared deck · Lifestitchr Atlas';
  const description = deck ? 'View this deck in Atlas.' : 'This shared deck is unavailable.';
  const canonical = new URL(pathname, origin).href;
  return new HTMLRewriter()
    .on('title', { element(element) { element.setInnerContent(title); } })
    .on('head', { element(element) {
      element.append(`<link rel="canonical" href="${escapeAttr(canonical)}">`
        + `<meta property="og:url" content="${escapeAttr(canonical)}">`
        + `<meta property="og:title" content="${escapeAttr(title)}">`
        + `<meta property="og:description" content="${description}">`, { html: true });
    } })
    .transform(new Response(html.body, { status: html.status, headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    } }));
}
