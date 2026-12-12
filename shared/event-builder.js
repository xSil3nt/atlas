import { deckCopyLimit, deckSizes } from './deck-rules.js';
import { identity } from './inventory.js';
import { MODE_DETAILS } from './modes.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const cloneDeck = deck => ({ main: { ...(deck?.main || {}) }, resource: { ...(deck?.resource || {}) } });
const emptyDeck = () => ({ main: {}, resource: {} });

function cardRows(catalog, section) {
  const cards = section === 'main'
    ? Object.values(catalog?.decks || {}).flat()
    : catalog?.resources || [];
  return cards.filter(card => card && identity(card));
}

function localDeadline(value) {
  if (!value) return 'No deadline set';
  const numeric = typeof value === 'number' || /^\d+$/.test(String(value)) ? Number(value) : NaN;
  const date = new Date(Number.isFinite(numeric) ? (numeric < 100000000000 ? numeric * 1000 : numeric) : value);
  return Number.isNaN(date.valueOf()) ? 'Deadline unavailable' : date.toLocaleString();
}

function localTime(value) {
  if (!value) return '';
  const numeric = typeof value === 'number' || /^\d+$/.test(String(value)) ? Number(value) : NaN;
  const date = new Date(Number.isFinite(numeric) ? (numeric < 100000000000 ? numeric * 1000 : numeric) : value);
  return Number.isNaN(date.valueOf()) ? '' : date.toLocaleString();
}

function total(deck) {
  return Object.values(deck || {}).reduce((sum, count) => sum + (Number.isSafeInteger(count) ? count : 0), 0);
}

function phaseAllowsEditing(event) {
  return event?.status === 'building';
}

function requestJson(fetcher, url, options) {
  return fetcher(url, { credentials: 'same-origin', ...options }).then(async response => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
    return body;
  });
}

/** Mount a tournament-only deck editor. It never reads or writes casual inventory. */
export function mountEventBuilder({ root, eventId, catalog, fetcher = fetch, initialDeck, matchingDecks = [], onModeChange, onDeckChange, onPackOpened, onExport, onClose } = {}) {
  if (!root || !eventId) throw new TypeError('A root element and event ID are required.');
  const id = encodeURIComponent(eventId);
  const cacheKey = `atlas-event-working-v1:${eventId}`;
  let detail;
  let working = emptyDeck();
  let baseRevision = null;
  let busy = false;
  let message = '';
  let messageKind = 'info';
  let chosenMode = null;
  let csrf = '';
  let filters = { main: '', resource: '' };
  let verifyUrl = '';

  function saveWorking() {
    try {
      sessionStorage.setItem(cacheKey, JSON.stringify({ mode: chosenMode, deck: working }));
    } catch { /* Keep the in-memory working deck available when storage is blocked. */ }
    onDeckChange?.(cloneDeck(working), { event: detail?.event, submittedRevision: baseRevision });
  }

  function cardCount(section, card) {
    return working[section][identity(card)] || 0;
  }

  function allowedCopies(section, card) {
    const limit = deckCopyLimit(chosenMode, section, card);
    if (chosenMode !== 'pack') return limit;
    if (section === 'main' || card.resourceType === 'peculiar') {
      const key = identity(card);
      return Math.min(limit, detail?.event?.entrant?.inventory?.[key] || 0);
    }
    return limit;
  }

  function setCount(section, card, amount) {
    if (!phaseAllowsEditing(detail?.event) || busy) return;
    const path = identity(card);
    const current = cardCount(section, card);
    const maxSection = deckSizes(chosenMode)?.[section] || 0;
    const maxCopies = Math.min(allowedCopies(section, card), maxSection - total(working[section]) + current);
    const next = Math.max(0, Math.min(maxCopies, amount));
    if (next) working[section][path] = next;
    else delete working[section][path];
    saveWorking();
    render();
  }

  function renderSection(section) {
    const cards = cardRows(catalog, section);
    const title = section === 'main' ? 'Main deck' : 'Resource deck';
    const filter = filters[section];
    const size = deckSizes(chosenMode)?.[section] || 0;
    const rows = cards.map(card => {
      const path = identity(card);
      const count = working[section][path] || 0;
      const cap = allowedCopies(section, card);
      const label = card.name || path.split('/').pop();
      const searchText = `${label} ${path}`.toLocaleLowerCase();
      const maxCount = Math.max(count, Math.min(cap, size - total(working[section]) + count));
      return `<li class="event-builder-card" data-search="${esc(searchText)}" ${filter && !searchText.includes(filter) ? 'hidden' : ''}><span>${esc(label)}</span><label>Copies <input type="number" min="0" max="${maxCount}" value="${count}" data-action="set-count" data-section="${section}" data-path="${esc(path)}" aria-label="Copies of ${esc(label)}" ${!phaseAllowsEditing(detail.event) || busy ? 'disabled' : ''}></label></li>`;
    }).join('');
    return `<section class="event-builder-section" data-builder-section="${section}" aria-labelledby="event-builder-${section}-title"><h3 id="event-builder-${section}-title">${title} <span>${total(working[section])}/${size}</span></h3><label>Search ${title.toLocaleLowerCase()}<input type="search" data-filter="${section}" value="${esc(filters[section])}" autocomplete="off"></label><div class="event-builder-list" tabindex="0" aria-label="${title} card list"><ul>${rows || '<li>No cards are available in this section.</li>'}<li data-no-results ${cards.length ? 'hidden' : ''}>No matching cards.</li></ul></div></section>`;
  }

  function render() {
    if (!detail) {
      root.innerHTML = `<section class="event-builder" aria-live="polite"><p>Loading event deck…</p></section>`;
      return;
    }
    const event = detail.event || detail;
    const submission = detail.submission || event.submission || null;
    verifyUrl ||= submission?.verifyUrl || detail.receipt?.verifyUrl || '';
    const submittedRevision = submission?.revision ?? 'None';
    const deadline = event.deadlines?.build ?? event.deadlines?.building ?? event.deadlines?.submission ?? event.buildDeadline ?? null;
    const readOnly = !phaseAllowsEditing(event);
    const exportAvailable = onExport && submission?.deck && ['locked', 'rounds', 'completed'].includes(event.status);
    const options = matchingDecks.filter(deck => deck?.mode === event.mode).map((deck, index) =>
      `<option value="${index}">${esc(deck.name || 'Saved deck')}</option>`).join('');
    const mode = MODE_DETAILS.find(item => item.id === event.mode);
    const packSummary = event.mode === 'pack'
      ? `<section class="event-builder-pool"><h3>Event pack pool</h3><p>${Object.values(event.entrant?.inventory || {}).reduce((sum, count) => sum + count, 0)} granted cards · ${event.entrant?.packsOpened || 0} packs opened</p>${event.entrant?.lastPack ? `<details><summary>View latest pack</summary>${packList(event.entrant.lastPack)}</details>` : '<p>Open your first pack when the event is building.</p>'}<button type="button" data-action="open-pack" ${readOnly || busy || (event.entrant?.packsOpened || 0) >= packLimit(event) ? 'disabled' : ''}>Open next event pack</button></section>` : '';
    root.innerHTML = `<section class="event-builder" aria-labelledby="event-builder-title">
      <header><div><h2 id="event-builder-title">${esc(event.title || 'Event deck')}</h2><p>${mode ? esc(mode.name) : ''}</p></div><button type="button" data-action="close">Close</button></header>
      <p>Build deadline: <time>${esc(localDeadline(deadline))}</time></p>
      <p>Last submitted revision: <strong>${esc(submittedRevision)}</strong>${submission?.submittedAt ? ` · submitted ${esc(localTime(submission.submittedAt))}` : ''}</p>
      ${verifyUrl ? `<div class="event-builder-receipt"><label>Verification link <input type="url" readonly data-verify-url value="${esc(verifyUrl)}"></label><a href="${esc(verifyUrl)}">View receipt</a><button type="button" data-action="copy-verify">Copy link</button></div>` : ''}
      ${exportAvailable ? `<div class="atlas-actions"><button type="button" data-action="export" data-section="main">Download registered main sheet</button><button type="button" data-action="export" data-section="resource">Download registered resource sheet</button></div>` : ''}
      ${submission && JSON.stringify(working) !== JSON.stringify(submission.deck || emptyDeck()) ? '<p>Working changes are not submitted.</p>' : ''}
      ${readOnly ? `<p role="status">Deck editing is unavailable while this event is ${esc(event.status)}.</p>` : ''}
      ${event.mode !== 'pack' && options ? `<label>Copy a matching saved deck <select data-action="copy-deck"><option value="">Choose a deck</option>${options}</select></label>` : ''}
      ${packSummary}
      ${renderSection('main')}${renderSection('resource')}
      <div class="event-builder-actions"><button type="button" data-action="submit" ${readOnly || busy ? 'disabled' : ''}>${busy ? 'Submitting…' : 'Submit deck'}</button></div>
      <p role="status" aria-live="polite" class="event-builder-message" data-kind="${esc(messageKind)}">${esc(message)}</p>
    </section>`;
  }

  function announce(text, kind = 'info') {
    message = text;
    messageKind = kind;
    render();
  }

  async function load() {
    try {
      const payload = await requestJson(fetcher, `/api/events/${id}`);
      detail = { ...payload, event: { ...(payload.event || payload), entrant: payload.entrant || payload.event?.entrant || payload.entrantData || payload.event?.entrantData } };
      chosenMode = detail.event.mode;
      baseRevision = detail.submission?.revision ?? detail.event.submission?.revision ?? 0;
      const submittedDeck = detail.submission?.deck ? cloneDeck(detail.submission.deck) : emptyDeck();
      let cached;
      try { cached = JSON.parse(sessionStorage.getItem(cacheKey) || 'null'); } catch { cached = null; }
      const firstDeck = matchingDecks.find(deck => deck?.mode === chosenMode)?.contents;
      const hasSubmission = Boolean(detail.submission?.deck);
      const starting = initialDeck?.mode === chosenMode ? initialDeck.contents || initialDeck : hasSubmission ? submittedDeck : firstDeck;
      working = cloneDeck(cached?.mode === chosenMode ? cached.deck : starting || (hasSubmission ? submittedDeck : emptyDeck()));
      saveWorking();
      onModeChange?.(chosenMode, { event: detail.event, deck: cloneDeck(working), submittedRevision: baseRevision });
      render();
    } catch (error) {
      root.innerHTML = `<section class="event-builder"><p role="alert">${esc(error.message)}</p><button type="button" data-action="close">Close</button></section>`;
    }
  }

  async function allocatePacks() {
    if (detail.event.mode !== 'pack' || detail.event.entrant?.packsAllocated) return;
    const result = await requestJson(fetcher, `/api/events/${id}/packs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atlas-CSRF': csrf }, body: '{}' });
    detail.event.entrant = { ...detail.event.entrant, ...result, packsAllocated: true };
  }

  function packLimit(event) {
    return event.settings?.pack_count ?? event.settings?.packCount ?? event.settings?.packsPerPlayer ?? 6;
  }

  function packList(pack) {
    const cards = Array.isArray(pack) ? pack : Object.entries(pack || {}).map(([path, count]) => ({ path, count }));
    return `<ul>${cards.map(card => `<li>${esc(card.name || card.path || card.url || 'Card')}${card.rarity ? ` · ${esc(card.rarity)}` : ''}${card.count > 1 ? ` × ${esc(card.count)}` : ''}</li>`).join('')}</ul>`;
  }

  async function openPack({ notify = true } = {}) {
    if (busy || !phaseAllowsEditing(detail.event)) return null;
    busy = true;
    render();
    try {
      await allocatePacks();
      const index = detail.event.entrant?.packsOpened || 0;
      const payload = await requestJson(fetcher, `/api/events/${id}/packs/${index}/open`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atlas-CSRF': csrf }, body: '{}',
      });
      const opened = payload.inventory || payload.pack?.inventory;
      detail.event.entrant = {
        ...detail.event.entrant,
        inventory: opened || detail.event.entrant?.inventory || {},
        lastPack: payload.pack?.cards || payload.pack || detail.event.entrant?.lastPack,
        packsOpened: payload.openedCount ?? index + 1,
        packsAllocated: true,
      };
      announce(`Pack ${(payload.index ?? index) + 1} opened. Its cards are now in your event pool.`, 'success');
      if (notify) onPackOpened?.(payload.pack, { index: payload.index ?? index, openNextPack: () => openPack({ notify: false }) });
      return payload.pack;
    } catch (error) {
      announce(error.message, 'error');
      return null;
    } finally {
      busy = false;
      render();
    }
  }

  async function submit() {
    if (busy) return;
    busy = true;
    render();
    try {
      const payload = await requestJson(fetcher, `/api/events/${id}/submission`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Atlas-CSRF': csrf },
        body: JSON.stringify({ expectedRevision: baseRevision, deck: cloneDeck(working) }),
      });
      const submission = payload.submission || payload;
      verifyUrl = payload.receipt?.verifyUrl || submission.verifyUrl || verifyUrl;
      detail.submission = submission;
      baseRevision = submission.revision;
      announce(`Revision ${baseRevision} submitted. Receipt digest: ${submission.digest || payload.receipt?.digest || 'recorded'}.`, 'success');
    } catch (error) {
      announce(error.message, 'error');
    } finally {
      busy = false;
      render();
    }
  }

  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'close') { onClose?.(); return; }
    if (action === 'submit') { await submit(); return; }
    if (action === 'export') {
      const submission = detail?.submission || detail?.event?.submission;
      if (!submission?.deck || !['locked', 'rounds', 'completed'].includes(detail.event?.status)) return;
      button.disabled = true;
      try { await onExport?.(button.dataset.section, submission.deck); }
      catch (error) { announce(error.message, 'error'); }
      finally { button.disabled = false; }
      return;
    }
    if (action === 'open-pack') { await openPack(); return; }
    if (action === 'copy-verify') {
      const input = root.querySelector('[data-verify-url]');
      if (!input) return;
      try {
        await navigator.clipboard.writeText(verifyUrl);
        announce('Verification link copied.', 'success');
      } catch {
        input.focus(); input.select(); announce('Select and copy the verification link.', 'info');
      }
      return;
    }
    const card = [...cardRows(catalog, button.dataset.section)].find(item => identity(item) === button.dataset.path);
    if (!card) return;
    if (action === 'add') setCount(button.dataset.section, card, cardCount(button.dataset.section, card) + 1);
    if (action === 'remove') setCount(button.dataset.section, card, cardCount(button.dataset.section, card) - 1);
  });
  root.addEventListener('change', event => {
    if (event.target.dataset.action === 'set-count') {
      const section = event.target.dataset.section;
      const path = event.target.dataset.path;
      const card = cardRows(catalog, section).find(item => identity(item) === path);
      if (!card) return;
      setCount(section, card, Number(event.target.value));
      const replacement = [...root.querySelectorAll('[data-action="set-count"]')]
        .find(input => input.dataset.section === section && input.dataset.path === path);
      replacement?.focus();
      return;
    }
    if (event.target.dataset.action !== 'copy-deck') return;
    if (!event.target.value) return;
    const deck = matchingDecks[Number(event.target.value)];
    if (!deck || deck.mode !== chosenMode) return;
    working = cloneDeck(deck.contents);
    saveWorking();
    render();
  });
  root.addEventListener('input', event => {
    const section = event.target.dataset.filter;
    if (!['main', 'resource'].includes(section)) return;
    const filter = event.target.value.trim().toLocaleLowerCase();
    filters[section] = filter;
    const container = root.querySelector(`[data-builder-section="${section}"]`);
    if (!container) return;
    let visible = 0;
    for (const row of container.querySelectorAll('.event-builder-card')) {
      row.hidden = !row.dataset.search.includes(filter);
      visible += Number(!row.hidden);
    }
    const empty = container.querySelector('[data-no-results]');
    if (empty) empty.hidden = visible > 0;
  });

  const controller = { refresh: load, getDeck: () => cloneDeck(working), getSubmittedRevision: () => baseRevision,
    getEvent: () => detail?.event,
    canOpenPack: () => Boolean(detail?.event?.mode === 'pack' && phaseAllowsEditing(detail.event)
      && (detail.event.entrant?.packsOpened || 0) < packLimit(detail.event)),
    openNextPack: () => openPack({ notify: false }) };
  controller.ready = (async () => {
    try {
      const account = await requestJson(fetcher, '/api/me');
      csrf = account.csrf || '';
      await load();
    } catch (error) {
      root.innerHTML = `<section class="event-builder"><p role="alert">${esc(error.message)}</p><button type="button" data-action="close">Close</button></section>`;
    }
  })();
  return controller;
}
