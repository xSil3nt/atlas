import './hand-tester.css';
import { el } from './dom.js';
import { createHandSession } from './hand-sim.js';

function iconButton(label, path) {
  const button = el('button', { type: 'button', className: 'hand-icon', title: label, 'aria-label': label });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(svg.namespaceURI, 'path');
  line.setAttribute('d', path);
  svg.append(line);
  button.append(svg);
  return button;
}

const closeIcon = 'M6 6l12 12M18 6L6 18';
const percent = value => (value * 100).toFixed(1) + '%';

function createOdds(session, toggle) {
  const columns = [
    ['Card', 'name'], ['Qty', 'totalCopies'], ['Opening', 'openingChance'],
    ['By turn 3', 'byTurn3Chance'], ['Next draw', 'nextDrawChance'],
  ];
  const close = iconButton('Close draw odds', closeIcon);
  const body = el('tbody');
  const state = session.getState();
  let section = state.mainTotal ? 'main' : 'resource';
  let order = 'name';
  let direction = 1;
  const tabs = ['main', 'resource'].map(key => el('button', {
    text: key === 'main' ? 'Main' : 'Resources',
    disabled: !state[key + 'Total'],
    onClick() {
      section = key;
      render();
    },
  }));
  const headers = columns.map(([text, key]) => el('th', { scope: 'col' }, [
    el('button', { text, onClick() {
      direction = order === key ? -direction : key === 'name' ? 1 : -1;
      order = key;
      render();
    } }),
  ]));
  const panel = el('section', { className: 'hand-odds', hidden: true, 'aria-label': 'Draw odds' }, [
    el('div', { className: 'hand-odds-title' }, [el('h3', { text: 'Draw odds' }), close]),
    el('div', { className: 'hand-tabs' }, tabs),
    el('div', { className: 'hand-table' }, [
      el('table', {}, [el('thead', {}, [el('tr', {}, headers)]), body]),
    ]),
  ]);

  function render() {
    tabs[0].setAttribute('aria-pressed', String(section === 'main'));
    tabs[1].setAttribute('aria-pressed', String(section === 'resource'));
    headers.forEach((header, i) => {
      if (columns[i][1] === order) header.setAttribute('aria-sort', direction > 0 ? 'ascending' : 'descending');
      else header.removeAttribute('aria-sort');
    });
    const rows = session.getDrawOdds(section);
    const name = row => row.card.name || row.path;
    rows.sort((a, b) => direction * (order === 'name' ? name(a).localeCompare(name(b)) : a[order] - b[order]));
    body.replaceChildren(...rows.map(row => el('tr', {}, [
      el('td', { text: name(row) }),
      el('td', { text: row.totalCopies }),
      el('td', { text: percent(row.openingChance) }),
      el('td', { text: percent(row.byTurn3Chance) }),
      el('td', { text: percent(row.nextDrawChance) }),
    ])));
  }

  function setOpen(open) {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) {
      render();
      close.focus();
    } else if (panel.contains(document.activeElement)) toggle.focus();
  }
  toggle.setAttribute('aria-expanded', 'false');
  toggle.onclick = () => setOpen(panel.hidden);
  close.onclick = () => setOpen(false);
  return { panel, setOpen, render };
}

export function openHandTester({ main, resource, backs, cardMeta, attachPreview } = {}) {
  const session = createHandSession({ main, resource, cardMeta });
  const selected = new Set();
  const turn = el('span', { className: 'hand-turn', 'aria-live': 'polite' });
  const chart = iconButton('Draw odds', 'M3 3v18h18M8 16v-5m5 5V5m5 11V9');
  const odds = createOdds(session, chart);
  const close = iconButton('Close test hand', closeIcon);
  const fresh = el('button', { text: 'New hand' });
  const mulligan = el('button', { text: 'Mulligan all' });
  const next = el('button', { className: 'atlas-primary', text: 'Next turn' });

  function deck(key, draw) {
    const count = el('small', { 'aria-live': 'polite' });
    const pile = el('button', { className: 'hand-pile', onClick: () => act(draw) }, [
      backs?.[key] ? el('img', { src: backs[key], alt: '', draggable: 'false' }) : null,
      el('span', { text: 'Draw' }, [count]),
    ]);
    const cards = el('div', { className: 'hand-cards' });
    const row = el('section', { className: 'hand-row hand-' + key, 'aria-label': key + ' deck' }, [cards, pile]);
    function update(items, remaining, selectable) {
      const previousCount = cards.childElementCount;
      pile.disabled = !remaining;
      count.textContent = remaining + ' left';
      pile.setAttribute('aria-label', 'Draw ' + key + ' card, ' + count.textContent);
      cards.style.setProperty('--count', Math.min(items.length, 7));
      cards.replaceChildren(...items.map((item, index) => {
        const card = item.card;
        const tile = el(selectable ? 'button' : 'div', { className: 'hand-card' }, [
          card.url ? el('img', { src: card.url, alt: card.name, draggable: 'false' }) : card.name,
        ]);
        if (index >= previousCount) tile.classList.add('just-drawn');
        attachPreview?.(tile, card);
        if (selectable) {
          tile.setAttribute('aria-pressed', 'false');
          tile.onclick = () => {
            if (selected.has(item.instanceId)) selected.delete(item.instanceId);
            else selected.add(item.instanceId);
            tile.setAttribute('aria-pressed', String(selected.has(item.instanceId)));
            updateLabel();
          };
        }
        return tile;
      }));
      if (!items.length) cards.append(el('p', { text: 'No ' + key + ' cards in this deck.' }));
    }
    return { row, update };
  }

  const hand = deck('main', session.drawMain);
  const resources = deck('resource', session.drawResource);
  const board = el('div', { className: 'hand-board' }, [hand.row, resources.row]);
  const dialog = el('dialog', { className: 'atlas-dialog hand-tester-dialog', 'aria-label': 'Test hand' }, [
    el('header', {}, [el('h2', { text: 'Test hand' }), turn, chart, close]),
    odds.panel,
    board,
    el('footer', {}, [fresh, mulligan, next]),
  ]);

  function updateLabel() {
    mulligan.textContent = selected.size ? 'Mulligan (' + selected.size + ')' : 'Mulligan all';
  }

  function act(action) {
    action?.();
    selected.clear();
    const state = session.getState();
    turn.textContent = 'Turn ' + state.turn;
    next.disabled = !state.mainRemaining && !state.resourceRemaining;
    mulligan.hidden = !state.canMulligan;
    updateLabel();
    hand.update(state.mainHand, state.mainRemaining, state.canMulligan);
    resources.update(state.resourceDrawn, state.resourceRemaining, false);
    if (!odds.panel.hidden) odds.render();
  }

  fresh.onclick = () => {
    act(session.newHand);
    board.scrollTop = 0;
  };
  next.onclick = () => act(session.nextTurn);
  mulligan.onclick = () => act(() => selected.size ? session.mulliganSelected(selected) : session.mulliganAll());
  close.onclick = () => dialog.close();
  dialog.addEventListener('click', event => {
    if (!odds.panel.hidden && !odds.panel.contains(event.target) && !chart.contains(event.target)) {
      odds.setOpen(false);
      if (!close.contains(event.target)) event.stopPropagation();
    } else if (event.target === dialog) dialog.close();
  }, true);
  dialog.addEventListener('cancel', event => {
    if (!odds.panel.hidden) {
      event.preventDefault();
      odds.setOpen(false);
    }
  });
  dialog.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    const space = event.code === 'Space' && !event.target.closest('button');
    const key = event.key.toLowerCase();
    if (space || key === 'n' || key === 'r') {
      event.preventDefault();
      (key === 'r' ? fresh : next).click();
    }
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  act();
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
