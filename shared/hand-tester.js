import './hand-tester.css';
import { RESOURCES } from './catalog.js';
import { el, pill, tokenIcon } from './dom.js';
import { createHandSession } from './hand-sim.js';

const HAND_SIZES_KEY = 'atlas-hand-sizes';

function readSavedSizes() {
  try {
    const raw = sessionStorage.getItem(HAND_SIZES_KEY);
    if (!raw) return { mainStart: 5, resourceStart: 2 };
    const parsed = JSON.parse(raw);
    const clamp = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.trunc(n))) : fallback;
    };
    return {
      mainStart: clamp(parsed?.mainStart, 5),
      resourceStart: clamp(parsed?.resourceStart, 2),
    };
  } catch {
    return { mainStart: 5, resourceStart: 2 };
  }
}

function writeSavedSizes(mainStart, resourceStart) {
  try {
    sessionStorage.setItem(HAND_SIZES_KEY, JSON.stringify({ mainStart, resourceStart }));
  } catch {}
}

function formatPct(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`;
}

export function openHandTester({
  title = '',
  main = {},
  resource = {},
  cardMeta = null,
  attachPreview = null,
} = {}) {
  const sizes = readSavedSizes();
  const session = createHandSession({
    main,
    resource,
    cardMeta,
    mainStart: sizes.mainStart,
    resourceStart: sizes.resourceStart,
  });

  const selectedIds = new Set();
  let oddsSection = 'main';

  const headingTitle = el('h2', { text: 'Opening hand' });
  const deckTitleEl = title ? el('span', { className: 'hand-tester__deck-title', text: title }) : null;
  const turnPill = pill('Turn 1', 'accent');
  const mulliganPill = pill('0 mulligans', 'muted');
  const headingLeft = el('div', { className: 'hand-tester__heading-info' }, [
    headingTitle,
    deckTitleEl,
    turnPill,
    mulliganPill,
  ]);
  const closeBtn = el('button', { type: 'button', className: 'atlas-modal-x', text: '×', 'aria-label': 'Close' });
  const head = el('header', { className: 'atlas-dialog-heading' }, [headingLeft, closeBtn]);

  const nextTurnBtn = el('button', { type: 'button', className: 'atlas-primary', text: 'Next turn' });
  const drawMainBtn = el('button', { type: 'button', className: 'atlas-ghost', text: '+1 Main' });
  const drawResBtn = el('button', { type: 'button', className: 'atlas-ghost', text: '+1 Resource' });
  const mulliganBtn = el('button', { type: 'button', className: 'atlas-ghost', text: 'Mulligan' });
  const newHandBtn = el('button', { type: 'button', className: 'atlas-ghost', text: 'New hand' });

  const mainStartInput = el('input', {
    type: 'number',
    min: '0',
    max: '10',
    step: '1',
    value: String(sizes.mainStart),
    'aria-label': 'Starting main hand size',
  });
  const resStartInput = el('input', {
    type: 'number',
    min: '0',
    max: '10',
    step: '1',
    value: String(sizes.resourceStart),
    'aria-label': 'Starting resource draw size',
  });

  const controls = el('div', { className: 'hand-tester__controls' }, [
    el('div', { className: 'hand-tester__buttons' }, [
      nextTurnBtn,
      drawMainBtn,
      drawResBtn,
      mulliganBtn,
      newHandBtn,
    ]),
    el('div', { className: 'hand-tester__sizes' }, [
      el('label', {}, [el('span', { text: 'Main' }), mainStartInput]),
      el('label', {}, [el('span', { text: 'Res' }), resStartInput]),
    ]),
  ]);

  const mainHeadingMeta = el('span', { className: 'hand-tester__meta' });
  const mainGrid = el('div', { className: 'hand-tester__cards' });
  const mainEmpty = el('p', { className: 'hand-tester__empty', text: 'No cards in main deck.', hidden: true });
  const mainSection = el('section', { className: 'hand-tester__section' }, [
    el('div', { className: 'hand-tester__section-head' }, [
      el('h3', {}, [el('span', { text: 'Main hand' }), mainHeadingMeta]),
      el('span', { className: 'hand-tester__hint', text: 'Click cards to mulligan · Hold Z/Alt or long-press to preview' }),
    ]),
    mainEmpty,
    mainGrid,
  ]);

  const resHeadingMeta = el('span', { className: 'hand-tester__meta' });
  const donorStrip = el('div', { className: 'hand-tester__donors' });
  const resGrid = el('div', { className: 'hand-tester__cards hand-tester__cards--resource' });
  const resEmpty = el('p', { className: 'hand-tester__empty', text: 'No cards in resource deck.', hidden: true });
  const resSection = el('section', { className: 'hand-tester__section' }, [
    el('div', { className: 'hand-tester__section-head' }, [
      el('h3', {}, [el('span', { text: 'Resource deck' }), resHeadingMeta]),
      donorStrip,
    ]),
    resEmpty,
    resGrid,
  ]);

  const oddsSummaryMeta = el('span', { className: 'hand-tester__meta' });
  const oddsMainBtn = el('button', { type: 'button', text: 'Main deck', 'aria-pressed': 'true' });
  const oddsResBtn = el('button', { type: 'button', text: 'Resource deck', 'aria-pressed': 'false' });
  const oddsToggle = el('div', { className: 'atlas-segmented', role: 'group', 'aria-label': 'Draw odds section' }, [
    oddsMainBtn,
    oddsResBtn,
  ]);
  const oddsCaption = el('span', { className: 'hand-tester__meta' });
  const oddsTbody = el('tbody');
  const oddsTable = el('table', { className: 'hand-tester__odds-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Card' }),
        el('th', { text: 'Qty' }),
        el('th', { text: 'Open' }),
        el('th', { text: 'By T3' }),
        el('th', { text: 'Next draw' }),
      ]),
    ]),
    oddsTbody,
  ]);
  const oddsDetails = el('details', { className: 'hand-tester__odds' }, [
    el('summary', {}, [el('span', { text: 'Draw odds' }), oddsSummaryMeta]),
    el('div', { className: 'hand-tester__odds-body' }, [
      el('div', { className: 'hand-tester__odds-head' }, [oddsToggle, oddsCaption]),
      el('div', { className: 'hand-tester__odds-table-wrap' }, [oddsTable]),
    ]),
  ]);

  const body = el('div', { className: 'hand-tester__body' }, [
    controls,
    mainSection,
    resSection,
    oddsDetails,
  ]);

  const dialog = el('dialog', { className: 'atlas-dialog hand-tester-dialog', 'aria-label': 'Opening hand tester' }, [
    head,
    body,
  ]);

  function updateMulliganLabel() {
    const count = selectedIds.size;
    mulliganBtn.textContent = count > 0 ? `Mulligan (${count})` : 'Mulligan';
  }

  function buildCardTile(item, { selectable = false } = {}) {
    const card = item.card || { path: item.path, name: item.path };
    const isSelected = selectable && selectedIds.has(item.instanceId);
    const tile = el('button', {
      type: 'button',
      className: `hand-tester__card${selectable ? '' : ' hand-tester__card--static'}${isSelected ? ' is-selected' : ''}`,
      ...(selectable ? { 'aria-pressed': String(isSelected) } : {}),
    });

    if (card.url) {
      const img = el('img', { src: card.url, alt: card.name || '', loading: 'lazy' });
      img.draggable = false;
      img.addEventListener('dragstart', e => e.preventDefault());
      tile.append(img);
    } else {
      tile.append(el('div', { className: 'hand-tester__card-fallback', text: card.name || item.path }));
    }

    if (item.drawnTurn > 1) {
      tile.append(el('span', { className: 'hand-tester__turn-badge', text: `T${item.drawnTurn}` }));
    }
    const mullTag = el('span', { className: 'hand-tester__mulligan-tag', text: 'Swap', hidden: !isSelected });
    tile.append(mullTag, el('span', { className: 'hand-tester__card-name', text: card.name || item.path }));

    if (selectable) {
      tile.addEventListener('click', () => {
        if (selectedIds.has(item.instanceId)) selectedIds.delete(item.instanceId);
        else selectedIds.add(item.instanceId);
        const nowSelected = selectedIds.has(item.instanceId);
        tile.classList.toggle('is-selected', nowSelected);
        tile.setAttribute('aria-pressed', String(nowSelected));
        mullTag.hidden = !nowSelected;
        updateMulliganLabel();
      });
    }

    attachPreview?.(tile, card);
    return tile;
  }

  function renderOdds(state) {
    const targetSection = oddsSection === 'resource' && state.resourceTotal > 0 ? 'resource' : 'main';
    oddsMainBtn.setAttribute('aria-pressed', String(targetSection === 'main'));
    oddsResBtn.setAttribute('aria-pressed', String(targetSection === 'resource'));
    oddsResBtn.disabled = state.resourceTotal === 0;

    const rows = session.getDrawOdds(targetSection);
    oddsSummaryMeta.textContent = `${rows.length} unique`;
    const deckSize = targetSection === 'resource' ? state.resourceTotal : state.mainTotal;
    const rem = targetSection === 'resource' ? state.resourceRemaining : state.mainRemaining;
    const startDraw = targetSection === 'resource' ? state.resourceStart : state.mainStart;
    oddsCaption.textContent = `${deckSize} cards · ${rem} left in deck · open ${Math.min(startDraw, deckSize)}`;

    oddsTbody.replaceChildren();
    if (!rows.length) {
      oddsTbody.append(el('tr', {}, [el('td', { colSpan: '5', text: 'No cards in this section.' })]));
      return;
    }
    for (const row of rows) {
      const tr = el('tr', { className: row.remainingCopies === 0 ? 'is-exhausted' : '' }, [
        el('td', {}, [
          el('span', { text: row.card?.name || row.path }),
          row.inHand > 0 ? el('span', { className: 'hand-tester__odds-inhand', text: `${row.inHand} drawn` }) : null,
        ]),
        el('td', { text: `×${row.totalCopies}` }),
        el('td', { text: formatPct(row.openingChance) }),
        el('td', { text: formatPct(row.byTurn3Chance) }),
        el('td', { text: formatPct(row.nextDrawChance) }),
      ]);
      oddsTbody.append(tr);
    }
  }

  function render() {
    const state = session.getState();

    turnPill.textContent = `Turn ${state.turn}`;
    mulliganPill.textContent = `${state.mulligans} ${state.mulligans === 1 ? 'mulligan' : 'mulligans'}`;
    mulliganPill.hidden = state.mulligans === 0;

    nextTurnBtn.disabled = state.mainRemaining === 0 && state.resourceRemaining === 0;
    drawMainBtn.disabled = state.mainRemaining === 0;
    drawResBtn.disabled = state.resourceRemaining === 0;
    mulliganBtn.disabled = state.mainTotal === 0;
    newHandBtn.disabled = state.mainTotal === 0 && state.resourceTotal === 0;
    updateMulliganLabel();

    mainHeadingMeta.textContent = `${state.mainHand.length} in hand · ${state.mainRemaining} left`;
    mainEmpty.hidden = state.mainTotal > 0;
    mainGrid.hidden = state.mainTotal === 0;
    mainGrid.replaceChildren(...state.mainHand.map(item => buildCardTile(item, { selectable: true })));

    resHeadingMeta.textContent = `${state.resourceDrawn.length} drawn · ${state.resourceRemaining} left`;
    resEmpty.hidden = state.resourceTotal > 0;
    resGrid.hidden = state.resourceTotal === 0;
    resGrid.replaceChildren(...state.resourceDrawn.map(item => buildCardTile(item, { selectable: false })));

    const donorTotals = Object.fromEntries(RESOURCES.map(r => [r, 0]));
    for (const item of state.resourceDrawn) {
      for (const organ of item.card?.resources || []) {
        if (organ in donorTotals) donorTotals[organ] += 1;
      }
    }
    donorStrip.replaceChildren();
    for (const organ of RESOURCES) {
      if (!donorTotals[organ]) continue;
      donorStrip.append(el('span', { className: 'hand-tester__donor-chip' }, [
        tokenIcon(organ),
        document.createTextNode(`×${donorTotals[organ]}`),
      ]));
    }

    if (oddsDetails.open) renderOdds(state);
    else {
      const targetSection = oddsSection === 'resource' && state.resourceTotal > 0 ? 'resource' : 'main';
      oddsSummaryMeta.textContent = `${session.getDrawOdds(targetSection).length} unique`;
    }
  }

  function applyStartSizes() {
    const clamp = (input, fallback) => {
      const num = Number(input.value);
      const clean = Number.isFinite(num) ? Math.max(0, Math.min(10, Math.trunc(num))) : fallback;
      input.value = String(clean);
      return clean;
    };
    const nextMain = clamp(mainStartInput, 5);
    const nextRes = clamp(resStartInput, 2);
    writeSavedSizes(nextMain, nextRes);
    selectedIds.clear();
    session.newHand({ mainStart: nextMain, resourceStart: nextRes });
    render();
  }

  nextTurnBtn.addEventListener('click', () => {
    session.nextTurn();
    render();
  });
  drawMainBtn.addEventListener('click', () => {
    session.drawMain(1);
    render();
  });
  drawResBtn.addEventListener('click', () => {
    session.drawResource(1);
    render();
  });
  mulliganBtn.addEventListener('click', () => {
    if (selectedIds.size > 0) {
      session.mulliganSelected([...selectedIds]);
      selectedIds.clear();
    } else {
      session.mulliganAll();
    }
    render();
  });
  newHandBtn.addEventListener('click', () => {
    selectedIds.clear();
    session.newHand();
    render();
  });

  mainStartInput.addEventListener('change', applyStartSizes);
  resStartInput.addEventListener('change', applyStartSizes);

  oddsMainBtn.addEventListener('click', () => {
    oddsSection = 'main';
    renderOdds(session.getState());
  });
  oddsResBtn.addEventListener('click', () => {
    oddsSection = 'resource';
    renderOdds(session.getState());
  });
  oddsDetails.addEventListener('toggle', () => {
    if (oddsDetails.open) renderOdds(session.getState());
  });

  dialog.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const interactive = event.target?.closest?.('input, textarea, select, button, a, summary');
    const key = event.key.toLowerCase();
    if (event.code === 'Space' && !interactive) {
      event.preventDefault();
      if (!nextTurnBtn.disabled) nextTurnBtn.click();
    } else if (key === 'n' && !event.target?.closest?.('input, textarea, select')) {
      event.preventDefault();
      if (!nextTurnBtn.disabled) nextTurnBtn.click();
    } else if (key === 'r' && !event.target?.closest?.('input, textarea, select')) {
      event.preventDefault();
      if (!newHandBtn.disabled) newHandBtn.click();
    }
  });

  closeBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });

  render();
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
