import { RESOURCES } from './catalog.js';
import { identity } from './inventory.js';
import { MODE_DETAILS, modeLabel } from './modes.js';
import { bindCardPreview, renderDeckBreakdown, renderDeckSections } from './deck-view.js';
import { copyText, el, flashCopied, renderTextWithTokens } from './dom.js';
import { openHandTester } from './hand-tester.js';

function entries(section) {
  return Array.isArray(section) ? section : Object.entries(section ?? {});
}

function decodeQueryDeck(search, catalog) {
  const params = new URLSearchParams(search || '');
  const mainCards = Object.values(catalog?.decks ?? {}).flat();
  const resCards = catalog?.resources ?? [];
  const decodeSection = (param, pool) => {
    const encoded = params.get(param);
    if (!encoded) return {};
    const map = {};
    try {
      for (const part of atob(encoded).split(';')) {
        const sep = part.lastIndexOf(':');
        if (sep === -1) continue;
        const name = part.slice(0, sep);
        const count = Number(part.slice(sep + 1));
        const card = pool.find(item => item.name === name);
        if (card && Number.isSafeInteger(count) && count > 0) {
          const key = identity(card);
          map[key] = (map[key] || 0) + count;
        }
      }
    } catch {
      return {};
    }
    return map;
  };
  const main = decodeSection('deck', mainCards);
  const resource = decodeSection('res', resCards);
  if (!Object.keys(main).length && !Object.keys(resource).length) {
    throw new Error('Deck not found.');
  }
  const modeParam = params.get('mode');
  const mode = MODE_DETAILS.some(item => item.id === modeParam) ? modeParam : 'normal';
  const name = (params.get('name') || '').trim().slice(0, 80) || 'Shared deck';
  const description = (params.get('desc') || '').trim().slice(0, 2000);
  return {
    id: null,
    mode,
    name,
    description,
    cover: null,
    contents: { main, resource },
    catalogSha: catalog?.sha || null,
    author: null,
  };
}

async function readJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(response.status === 404 ? 'Deck not found.' : 'Could not load deck.');
  return response.json();
}

export async function mountSharedDeck(root, {
  path,
  search = '',
  currentCatalog,
  copyDeck,
  exportDeckSheet = null,
  notify = null,
  attachPreview = null,
  openCardPreview = null,
  onOpenInBuilder = null,
}) {
  const tokenMatch = /^\/share\/([a-f0-9]{64})$/.exec(path);
  const isQueryShare = path === '/share' || path === '/share/';
  const panel = el('section', { className: 'atlas-panel shared-deck' });
  const card = el('div', { className: 'shared-deck__card' }, [
    el('h2', { className: 'shared-deck__heading', text: 'Shared deck' }),
    el('p', { className: 'shared-deck__loading', text: 'Loading…' }),
  ]);
  panel.append(card);
  root.replaceChildren(panel);

  try {
    let shared;
    if (tokenMatch) {
      shared = (await readJson(`/api/shared-decks/${encodeURIComponent(tokenMatch[1])}`)).deck;
    } else if (isQueryShare) {
      shared = decodeQueryDeck(search, currentCatalog);
    } else {
      throw new Error('Deck not found.');
    }

    const deck = shared.contents || { main: {}, resource: {} };
    const sha = shared.catalogSha;
    const mode = shared.mode || 'normal';
    const deckCatalog = sha && sha !== currentCatalog?.sha
      ? (await readJson('/api/cards/' + encodeURIComponent(sha)).catch(() => null)) || currentCatalog
      : currentCatalog;
    const cards = new Map(
      [...Object.values(deckCatalog?.decks ?? {}).flat(), ...(deckCatalog?.resources ?? [])]
        .map(item => [identity(item), item]),
    );
    const cardMeta = cardPath => cards.get(cardPath) || null;
    const modeName = modeLabel(mode) || 'Constructed';

    const mainMap = Object.fromEntries(entries(deck.main).filter(([, count]) => Number(count) > 0));
    const resMap = Object.fromEntries(entries(deck.resource).filter(([, count]) => Number(count) > 0));
    const mainEntries = Object.entries(mainMap);
    const resEntries = Object.entries(resMap);
    const mainTotal = mainEntries.reduce((sum, [, count]) => sum + Number(count), 0);
    const resTotal = resEntries.reduce((sum, [, count]) => sum + Number(count), 0);

    const coverPath = shared.cover || mainEntries[0]?.[0] || resEntries[0]?.[0];
    const coverCard = coverPath ? cards.get(coverPath) : null;

    const hero = el('div', {
      className: `shared-deck__hero${coverCard?.url ? '' : ' shared-deck__hero--no-art'}`,
    });
    if (coverCard?.url) {
      const coverImg = el('img', { className: 'shared-deck__art', src: coverCard.url, alt: '' });
      bindCardPreview(coverImg, coverCard, { attachPreview, openCardPreview });
      hero.append(coverImg);
    }

    const info = el('div', { className: 'shared-deck__hero-info' });
    info.append(el('h2', { className: 'shared-deck__heading', text: shared.name || 'Shared deck' }));
    if (shared.author) {
      info.append(el('p', { className: 'shared-deck__author', text: `By ${shared.author}` }));
    }
    info.append(
      el('div', { className: 'shared-deck__meta', text: `${modeName} · ${mainTotal} main, ${resTotal} resource` }),
    );

    const breakdown = el('div', { className: 'deck-view__breakdown', hidden: true });
    renderDeckBreakdown(breakdown, mainEntries, cardMeta);
    if (!breakdown.hidden) info.append(breakdown);

    const status = el('p', { className: 'shared-deck__status', role: 'status' });
    const saveBtn = el('button', { type: 'button', className: 'atlas-primary', text: 'Save to My Decks' });
    const viewLibraryLink = el('a', { href: '/decks', className: 'atlas-ghost', text: 'View in My Decks', hidden: true });
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      status.textContent = '';
      try {
        await copyDeck({
          name: shared.name || 'Shared deck',
          description: shared.description || '',
          cover: shared.cover || null,
          mode,
          contents: { main: mainMap, resource: resMap },
          casualPool: {},
          packsOpened: 0,
          catalogSha: sha || null,
        });
        saveBtn.textContent = 'Saved';
        viewLibraryLink.hidden = false;
        notify?.('Saved to My Decks.', 'success');
      } catch (error) {
        saveBtn.disabled = false;
        status.textContent = error.message || 'Could not save deck.';
      }
    });

    const actionRow = el('div', { className: 'shared-deck__actions' }, [saveBtn, viewLibraryLink]);
    if (onOpenInBuilder) {
      actionRow.append(el('button', {
        type: 'button',
        className: 'atlas-ghost',
        text: 'Open in builder',
        onClick: () => onOpenInBuilder({
          mode,
          main: mainMap,
          resource: resMap,
          catalogSha: sha || null,
        }),
      }));
    }

    const copyLinkBtn = el('button', {
      type: 'button',
      className: 'atlas-ghost',
      text: 'Copy link',
      onClick: async () => {
        if (await copyText(location.href)) {
          flashCopied(copyLinkBtn, 'Copy link', { label: 'Copied', duration: 1500 });
          notify?.('Link copied.', 'success');
        } else {
          notify?.('Could not copy link.', 'warning');
        }
      },
    });
    actionRow.append(copyLinkBtn);
    if (mainTotal || resTotal) {
      actionRow.append(el('button', {
        type: 'button',
        className: 'atlas-ghost',
        text: 'Test hand',
        onClick: () => openHandTester({
          backs: deckCatalog?.backs,
          main: mainMap,
          resource: resMap,
          cardMeta,
          attachPreview,
        }),
      }));
    }
    info.append(actionRow, status);
    hero.append(info);

    const children = [hero];
    const descText = (shared.description || '').trim();
    if (descText) {
      const description = el('p', { className: 'shared-deck__desc' });
      renderTextWithTokens(description, descText);
      children.push(description);
    }

    const sections = el('div', { className: 'deck-view__sections' });
    renderDeckSections(sections, {
      main: mainMap,
      resource: resMap,
      cardMeta,
      exportDeckSheet: exportDeckSheet
        ? (sectionKey, target) => exportDeckSheet(sectionKey, target.contents, deckCatalog)
        : null,
      notify,
      attachPreview,
      openCardPreview,
      sectionHeadingTag: 'h3',
    });

    children.push(sections);
    card.replaceChildren(...children);
  } catch (error) {
    card.replaceChildren(
      el('h2', { className: 'shared-deck__heading', text: 'Shared deck' }),
      el('p', { className: 'shared-deck__error', text: error.message || 'Could not load deck.' }),
    );
  }
}
