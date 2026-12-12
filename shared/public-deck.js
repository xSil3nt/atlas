import { MODE_DETAILS } from './modes.js';
import { identity } from './inventory.js';

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function entries(section) {
  return Array.isArray(section) ? section : Object.entries(section ?? {});
}

function deckSection(title, value, current, cards) {
  const result = node('section');
  result.className = 'atlas-deck-section';
  const counts = new Map(entries(current));
  const rows = entries(value);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);
  result.append(node('h3', title + ' · ' + total));
  const list = node('ul');
  for (const [path, count] of rows) {
    const card = cards.get(path);
    const prior = counts.get(path) || 0;
    const delta = current === null || count === prior ? '' : ` (${count > prior ? '+' : ''}${count - prior})`;
    list.append(node('li', `${count}× ${card?.name ?? path}${delta}`));
    counts.delete(path);
  }
  for (const [path, prior] of counts) {
    if (prior) list.append(node('li', `0× ${cards.get(path)?.name ?? path} (−${prior})`));
  }
  if (!list.children.length) result.append(node('p', 'Empty'));
  else result.append(list);
  return result;
}

async function read(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error(response.status === 404 ? 'This link is no longer available.' : 'Atlas is temporarily unavailable.');
  return response.json();
}

export async function mountPublicDeck(root, { path, currentCatalog, getWorkingDeck, copyDeck }) {
  const [, route, token] = path.split('/');
  const receiptPage = route === 'verify';
  const heading = node('h2', receiptPage ? 'Deck receipt' : 'Shared deck');
  const body = node('div');
  body.className = 'atlas-panel atlas-public-deck';
  body.append(heading, node('p', 'Loading…'));
  root.replaceChildren(body);

  try {
    const result = await read(`/api/${receiptPage ? 'verify' : 'shared-decks'}/${encodeURIComponent(token)}`);
    const receipt = result.submission;
    const shared = result.deck;
    const deck = receiptPage ? receipt.deck : shared.contents;
    const sha = receiptPage ? result.event.catalogSha : shared.catalogSha;
    const mode = receiptPage ? result.event.mode : shared.mode;
    const catalogue = deck && sha && sha !== currentCatalog?.sha
      ? await read('/api/cards/' + encodeURIComponent(sha)).catch(() => null) : currentCatalog;
    const cards = new Map([...Object.values(catalogue?.decks ?? {}).flat(), ...(catalogue?.resources ?? [])]
      .map(card => [identity(card), card]));
    const modeName = MODE_DETAILS.find(item => item.id === mode)?.name;
    body.replaceChildren(heading);
    if (receiptPage) {
      heading.textContent = result.event.title;
      body.append(node('p', `${result.entrant.name} · ${modeName} · Revision ${receipt.revision}`));
      const details = node('dl');
      details.append(node('dt', 'Submitted'), node('dd', new Date(receipt.submittedAt * 1000).toLocaleString()),
        node('dt', 'SHA-256'), node('dd', receipt.digest));
      body.append(details);
    } else {
      heading.textContent = shared.name;
      body.append(node('p', modeName || 'Shared deck'));
      if (shared.description) body.append(node('p', shared.description));
    }
    if (!deck) {
      body.append(node('p', 'This event is keeping the submitted list private.'));
      return;
    }
    const active = receiptPage ? null : getWorkingDeck(mode);
    const sections = node('div');
    sections.className = 'atlas-deck-sections';
    sections.append(deckSection('Main deck', deck.main, active?.main ?? null, cards),
      deckSection('Resources', deck.resource, active?.resource ?? null, cards));
    body.append(sections);
    if (!receiptPage) {
      const copy = node('button', 'Save a copy to My Decks');
      const status = node('p');
      status.setAttribute('role', 'status');
      copy.addEventListener('click', () => {
        try {
          copyDeck({ ...shared, contents: { main: Object.fromEntries(entries(deck.main)), resource: Object.fromEntries(entries(deck.resource)) },
            casualPool: {}, packsOpened: 0 });
          status.textContent = 'Copied to My Decks.';
          copy.disabled = true;
        } catch {
          status.textContent = 'This browser could not save the deck.';
        }
      });
      body.append(copy, status);
    }
  } catch (error) {
    body.replaceChildren(heading, node('p', error.message));
  }
}
