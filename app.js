import { factions, matchesFaction } from './shared/factions.js';
import { mountSearchHelper } from "./shared/search-helper.js";
import { compileCardSearch } from './shared/card-search.js';
import { availableSortsForMode, CARD_SORTS, CARD_SORT_DIRECTIONS, DEFAULT_DESCENDING_SORTS, sortCatalogCards } from './shared/card-sort.js';
import { DECK_GROUP_MODES, groupDeckEntries } from './shared/deck-groups.js';
const mdiGraveStone = "M10,2H14C17.31,2 19,4.69 19,8V18.66C16.88,17.63 15.07,17 12,17C8.93,17 7.12,17.63 5,18.66V8C5,4.69 6.69,2 10,2M8,8V9.5H16V8H8M9,12V13.5H15V12H9M3,22V21.31C5.66,19.62 13.23,15.84 21,21.25V22H3Z";
const mdiLightningBolt = "M11 15H6L13 1V9H18L11 23V15Z";
import { MODE_IDS, shareMode } from './shared/modes.js';
import { mountModeMenu } from './shared/mode-menu.js';
import { STARTER_DECKS } from './shared/starter-decks.js';
import { MODES, MAX_LIMITED_PACKS, STORAGE_KEY, identity, readState, limitDeck, grant, availableCopies } from './shared/inventory.js';
import { deckSizes, deckCopyLimit } from './shared/deck-rules.js';
import { MAIN_GROUPS, MAX_ATLAS_UPLOAD_BYTES, RESOURCES } from "./shared/catalog.js";
import { copyText, modeLabel } from './shared/dom.js';
import { mountDeckLibrary } from './shared/deck-library.js';
import { openDeckAnalytics } from './shared/deck-analytics.js';
import { accountReady, accountRequest, atlasAccount, setSignoutHandler } from './shared/account-menu.js';
import { confirmDialog } from './shared/ui-dialogs.js';
import { initThemeEngine } from './shared/theme-engine.js';
import { mountThemePicker } from './shared/theme-picker.js';
initThemeEngine();
mountThemePicker();
const ATLAS_COLS = 10;
const ATLAS_ROWS = 7;
const MAX_COPIES = 3;
const RESOURCE_MAX_PECULIAR = 3;

let allCards = null;
let packsActive = false, packsController, packsLoading, catalogReady;
let myDeck = {};
let resourceCounts = {};
let activeTab = "All";
let searchQuery = "";
let searchPredicate = null;
const searchDeckContext = { isInDeck: card => Boolean(myDeck[card.url] || resourceCounts[card.url]) };
let activeFilters = new Set();
let exclusiveFilter = false;
let factionFilter = null;
let deckDrawerOpen = false;

const modesEnabled = !!document.getElementById('atlas-modes');
const entryUrl = new URL(location.href);
const queryMode = entryUrl.searchParams.get('mode');
const entryMode = MODE_IDS.includes(queryMode) ? queryMode : null;
const linkedMode = shareMode(entryUrl);
if (linkedMode) {
  const shareUrl = new URL('/share', location.origin);
  shareUrl.searchParams.set('mode', linkedMode);
  for (const key of ['deck', 'res', 'name', 'desc']) {
    const val = entryUrl.searchParams.get(key);
    if (val !== null) shareUrl.searchParams.set(key, val);
  }
  history.replaceState(null, '', shareUrl.pathname + shareUrl.search);
}
const modeMenu = mountModeMenu(document.getElementById('atlas-modes'), next => setMode(next));
let mode = entryMode || 'normal', inventory = {}, packsOpened = 0, savedDecks = {normal: {}, pack: {}}, storageWarning = false, persistenceAvailable = true;
let workingStorageKey = STORAGE_KEY, deckLibrary, openingDeck = false, cardsByPath = new Map();
let tournamentContext = null, packsControllerSourceId = null;
let cardSort = mode === 'pack' ? "amount" : "resource";
let cardSortReversed = false;
let updateSortControl = null;
let deckGroupMode = (() => {
  try {
    const saved = localStorage.getItem('atlas-deck-group');
    return DECK_GROUP_MODES.some(item => item.id === saved) ? saved : 'added';
  } catch {
    return 'added';
  }
})();
function renderDeckGroupBar(visible) {
  const bar = document.getElementById('deck-group-bar');
  if (!bar) return;
  if (!bar.childElementCount) {
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Group deck cards');
    for (const option of DECK_GROUP_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = option.label;
      btn.dataset.groupMode = option.id;
      btn.addEventListener('click', () => {
        if (deckGroupMode === option.id) return;
        deckGroupMode = option.id;
        try { localStorage.setItem('atlas-deck-group', option.id); } catch {}
        renderDeckSidebar();
      });
      bar.appendChild(btn);
    }
  }
  bar.hidden = !visible;
  for (const btn of bar.querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.groupMode === deckGroupMode));
  }
}
const MAX_UNDO_HISTORY = 50;
let undoStack = [];
let redoStack = [];
function pushUndoSnapshot() {
  if (!allCards) return;
  undoStack.push(snapshot());
  if (undoStack.length > MAX_UNDO_HISTORY) undoStack.shift();
  redoStack = [];
}
function clearUndoHistory() {
  undoStack = [];
  redoStack = [];
}
function undoDeck() {
  if (!undoStack.length || !allCards) return;
  redoStack.push(snapshot());
  const prev = undoStack.pop();
  restoreDeck(prev);
  clearAtlasLink();
  renderGrid();
  renderSidebar();
  showToast("Undone", "info");
}
function redoDeck() {
  if (!redoStack.length || !allCards) return;
  undoStack.push(snapshot());
  const next = redoStack.pop();
  restoreDeck(next);
  clearAtlasLink();
  renderGrid();
  renderSidebar();
  showToast("Redone", "info");
}
function syncSortForMode(previousMode, nextMode) {
  if (nextMode !== 'pack' && cardSort === 'amount') {
    cardSort = 'resource';
    cardSortReversed = false;
  } else if (nextMode === 'pack' && previousMode !== 'pack' && cardSort === 'resource' && !cardSortReversed) {
    cardSort = 'amount';
    cardSortReversed = false;
  }
}
function maxLimitedPacks() { return tournamentContext ? tournamentContext.packCount : MAX_LIMITED_PACKS; }
modeMenu.update(mode, false);
function mainDeckSize() { return deckSizes(mode).main; }
function resourceDeckSize() { return deckSizes(mode).resource; }
function owned(card) { return mode === 'pack' ? availableCopies(card, inventory) : Infinity; }
function mainLimit() { return deckCopyLimit(mode, 'main'); }
function resourceLimit(card) { return deckCopyLimit(mode, 'resource', card); }
function snapshot() {
  return {main: Object.fromEntries(Object.values(myDeck).map(c => [identity(c), c.count])),
    resource: Object.fromEntries((allCards?.resources || []).filter(c => resourceCounts[c.url])
      .map(c => [identity(c), resourceCounts[c.url]]))};
}
function getWorkingDeck(selectedMode = mode) {
  const contents = selectedMode === mode ? snapshot() : savedDecks[selectedMode] ?? {};
  return { ...contents, mode: selectedMode,
    inventory: selectedMode === 'pack' ? { ...inventory } : {}, packsOpened: selectedMode === 'pack' ? packsOpened : 0 };
}
function updateActiveDeckBar(info) {
  const bar = document.getElementById('active-deck-bar');
  const nameEl = document.getElementById('active-deck-name');
  const syncEl = document.getElementById('active-deck-sync');
  if (!bar || !nameEl || !syncEl) return;
  if (!info?.name) {
    bar.hidden = true;
    nameEl.textContent = '';
    syncEl.textContent = '';
    return;
  }
  bar.hidden = false;
  nameEl.textContent = info.name;
  const tones = {
    synced: ['Synced', 'success'],
    saving: ['Saving…', 'accent'],
    pending: ['Pending', 'warning'],
    conflict: ['Conflict', 'danger'],
    device: ['On device', 'muted'],
    unsaved: ['Modified', 'warning'],
  };
  const [label, tone] = tones[info.syncState] || ['Saved', 'muted'];
  syncEl.textContent = label;
  syncEl.dataset.tone = tone;
}
function applyWorkingDeck(next) {
  if (!allCards) throw Error('Catalog still loading.');
  if (tournamentContext) exitTournamentMode({ navigateBack: false });
  clearUndoHistory();
  const returnToBuilder = Boolean(document.body.dataset.atlasPage);
  openingDeck = true;
  try {
    if (returnToBuilder) {
      const targetUrl = next.mode && next.mode !== 'normal' ? '/?mode=' + encodeURIComponent(next.mode) : '/';
      history.pushState(null, '', targetUrl);
    }
    const prevMode = mode;
    setMode(next.mode, false);
    syncSortForMode(prevMode, mode);
    if (mode === 'pack') {
      inventory = { ...next.inventory };
      packsOpened = next.packsOpened ?? 0;
      if (packsActive) switchTab(activeTab);
      packsController?.restart();
    }
    const knownPaths = new Set([...Object.values(allCards.decks).flat(), ...allCards.resources].map(identity));
    const missing = [...Object.keys(next.main ?? {}), ...Object.keys(next.resource ?? {})].filter(path => !knownPaths.has(path));
    restoreDeck(next);
    clearAtlasLink();
    renderMode();
    const resourceOnly = !Object.keys(myDeck).length && Object.keys(resourceCounts).length;
    switchTab(resourceOnly ? 'Resource' : 'All');
    if (returnToBuilder) {
      renderCurrentRoute(allCards);
    }
    if (missing.length) showWarning(`${missing.length} saved ${missing.length === 1 ? 'card is' : 'cards are'} missing from the current catalog.`);
  } finally {
    openingDeck = false;
  }
}
function restoreDeck(value = {}) {
  const {main, resource} = getDeckCounts(value);
  myDeck = Object.fromEntries(MAIN_GROUPS.flatMap(f => allCards.decks[f] || [])
    .filter(c => main[c.url]).map(c => [c.url, {...c, count: main[c.url]}]));
  resourceCounts = resource;
}
function getDeckCounts(value) {
  value = value || {};
  const main = MAIN_GROUPS.flatMap(f => allCards.decks[f] || []);
  const allowed = mode === 'pack' ? inventory : null;
  return {
    main: limitDeck(main, value.main, allowed, mainDeckSize(), mainLimit),
    resource: limitDeck(allCards.resources || [], value.resource, allowed, resourceDeckSize(), resourceLimit),
  };
}
function saveState() {
  if (tournamentContext) {
    try {
      sessionStorage.setItem(`atlas-tournament-draft:${tournamentContext.eventId}`, JSON.stringify(snapshot()));
    } catch {}
    renderTournamentBanner();
    return;
  }
  if (!modesEnabled || !allCards) return;
  savedDecks[mode] = snapshot();
  if (!openingDeck) deckLibrary?.trackWorkingDeck();
  if (!persistenceAvailable) return;
  try { localStorage.setItem(workingStorageKey, JSON.stringify({version: 1, mode, inventory, packsOpened, decks: savedDecks})); }
  catch { warnStorage(); }
}
function restoreWorkingState(account) {
  workingStorageKey = account?.id ? `${STORAGE_KEY}:account:${account.id}` : STORAGE_KEY;
  let loaded;
  try { loaded = readState(localStorage, workingStorageKey); } catch { loaded = { failed: true }; }
  if (account?.id && !loaded.state && !loaded.failed) loaded = adoptGuestWorkingState() ?? loaded;
  if (loaded.failed) warnStorage();
  const saved = loaded.state;
  const prevMode = mode;
  inventory = saved?.inventory ?? {};
  packsOpened = saved?.packsOpened ?? 0;
  savedDecks = saved?.decks ?? { normal: {}, pack: {}, anarchy: {} };
  mode = saved?.mode ?? 'normal';
  syncSortForMode(prevMode, mode);
}
// First sign-in on this device: the guest builder deck moves to the account.
function adoptGuestWorkingState() {
  try {
    const guest = readState(localStorage, STORAGE_KEY);
    if (!guest.state) return null;
    localStorage.setItem(workingStorageKey, JSON.stringify(guest.state));
    localStorage.removeItem(STORAGE_KEY);
    return guest;
  } catch { return null; }
}
function warnStorage() {
  persistenceAvailable = false;
  if (storageWarning) return;
  storageWarning = true;
  showWarning('Storage unavailable. Changes won\'t persist.');
  const note = document.getElementById('storage-note');
  if (note) note.hidden = false;
}
function renderMode() {
  document.body.dataset.mode = mode;
  const poolComplete = packsOpened >= maxLimitedPacks();
  document.querySelector('.packs-link')?.toggleAttribute('hidden', mode !== 'pack' || poolComplete);
  document.getElementById('copy-opened-pool').hidden = mode !== 'pack' || !poolComplete;
  document.getElementById('clear-packs-btn')?.toggleAttribute('hidden', mode !== 'pack' || Boolean(tournamentContext));
  updateSortControl?.();
  modeMenu.update(mode, !!allCards);
}
function setMode(next, openPack = true) {
  if (tournamentContext) return;
  if (!modesEnabled || !allCards || !MODES.includes(next)) return;
  if (next !== mode) {
    const prevMode = mode;
    savedDecks[mode] = snapshot(); mode = next;
    syncSortForMode(prevMode, mode);
    clearUndoHistory();
    restoreDeck(savedDecks[mode]);
    clearAtlasLink(); hidePreview(); hoveredCard = null;
    renderMode(); renderGrid(); renderSidebar();
    const url = new URL(location.href); url.searchParams.delete('deck'); url.searchParams.delete('res');
    url.pathname = '/';
    if (mode !== 'normal') url.searchParams.set('mode', mode); else url.searchParams.delete('mode');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    saveState();
  }
  if (mode === 'pack' && openPack) showPacks();
  else if (mode !== 'pack' && packsActive) switchTab(activeTab);
}
function clearPacks() {
  if (mode !== 'pack') return;
  if (!window.confirm('Reset all opened pack cards? This cannot be undone.')) return;
  clearUndoHistory();
  inventory = {}; packsOpened = 0; myDeck = {}; resourceCounts = {};
  savedDecks.pack = {};
  clearAtlasLink(); hidePreview(); hoveredCard = null;
  const url = new URL(location.href);
  url.searchParams.delete('deck'); url.searchParams.delete('res');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  saveState(); renderMode();
  packsController?.restart();
  renderGrid(); renderSidebar();
  showToast('Collection reset', 'info');
}

function acquireCards(cards) {
  if (tournamentContext) return true;
  if (packsOpened >= MAX_LIMITED_PACKS) return false;
  packsOpened++;
  inventory = grant(inventory, cards);
  renderMode();
  saveState(); renderStarters();
  renderGrid();
}
function renderStarters() {
  const section = document.getElementById('starter-decks');
  if (!section || !allCards) return;
  section.hidden = mode !== 'normal' || isResourceTab() || Object.keys(myDeck).length > 0;
  if (section.hidden) return;
  const allMain = MAIN_GROUPS.flatMap(group => allCards.decks[group] || []);
  for (const button of section.querySelectorAll('[data-deck]')) {
    const group = button.dataset.deck;
    const starter = STARTER_DECKS[group];
    const cards = allCards.decks[group] || [];
    const cover = (starter?.cover && allMain.find(card => identity(card) === starter.cover))
      || cards.find(card => card.artist)
      || cards[0];
    if (cover?.url && !button.querySelector('.starter-art')) {
      const art = new Image();
      art.alt = '';
      art.className = 'starter-art';
      art.src = cover.url;
      button.prepend(art);
    }
    button.querySelector('.starter-availability').textContent = '›';
  }
}

const LAYOUT_BREAKPOINTS = { compact: 1024, narrow: 600 };

function isMobileLayout() {
  return window.matchMedia(`(max-width: ${LAYOUT_BREAKPOINTS.compact}px)`).matches;
}

function showToast(msg, type = "info", { actionLabel = null, onAction = null, duration = null } = {}) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "toast " + type;
  const label = document.createElement("span");
  label.textContent = msg;
  toast.appendChild(label);
  const timeoutMs = duration ?? (actionLabel ? 5000 : 2800);
  const timer = setTimeout(() => toast.remove(), timeoutMs);
  if (actionLabel && typeof onAction === "function") {
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "toast-action";
    actionBtn.textContent = actionLabel;
    actionBtn.addEventListener("click", () => {
      clearTimeout(timer);
      toast.remove();
      onAction();
    });
    toast.appendChild(actionBtn);
  }
  container.appendChild(toast);
}

function showWarning(msg) {
  showToast(msg, "warning");
}

function updateDeckProgress(current, max) {
  const bar = document.getElementById("deck-progress");
  const fill = document.getElementById("deck-progress-fill");
  if (!bar || !fill) return;
  const pct = max > 0 ? Math.min(100, (current / max) * 100) : 0;
  fill.style.width = pct + "%";
  bar.setAttribute("aria-valuenow", String(current));
  bar.setAttribute("aria-valuemax", String(max));
  bar.classList.toggle("near-max", current >= max * 0.85 && current < max);
  bar.classList.toggle("complete", current >= max && max > 0);
}

function updateResultsCount(count) {
  const el = document.getElementById("results-count");
  if (!el) return;
  el.textContent = count > 0 ? `${count} card${count !== 1 ? "s" : ""}` : "";
}

function updateDeckEmpty(isEmpty) {
  const empty = document.getElementById("deck-empty");
  if (!empty) return;
  empty.classList.toggle("visible", isEmpty);
  empty.setAttribute("aria-hidden", isEmpty ? "false" : "true");
}

function updateDeckFab(count) {
  const fabCount = document.getElementById("deck-fab-count");
  if (!fabCount) return;
  fabCount.textContent = count;
  updateDrawerA11y();
}

function updateDrawerA11y() {
  const sidebar = document.getElementById("sidebar");
  const fab = document.getElementById("deck-fab");
  if (!sidebar || !fab) return;
  if (!isMobileLayout()) {
    sidebar.removeAttribute("aria-hidden");
    fab.hidden = true;
    fab.removeAttribute("aria-expanded");
    fab.setAttribute("aria-label", "Open deck panel");
    return;
  }
  fab.hidden = deckDrawerOpen;
  sidebar.setAttribute("aria-hidden", deckDrawerOpen ? "false" : "true");
  fab.setAttribute("aria-expanded", deckDrawerOpen ? "true" : "false");
  fab.setAttribute("aria-label", deckDrawerOpen ? "Close deck panel" : "Open deck panel");
}

function openDeckDrawer() {
  deckDrawerOpen = true;
  document.getElementById('sidebar').scrollTop = 0;
  document.getElementById("sidebar")?.classList.add("drawer-open");
  const backdrop = document.getElementById("drawer-backdrop");
  if (backdrop) {
    backdrop.hidden = false;
    backdrop.classList.add("visible");
  }
  updateDrawerA11y();
}

function closeDeckDrawer() {
  deckDrawerOpen = false;
  document.getElementById("sidebar")?.classList.remove("drawer-open");
  const backdrop = document.getElementById("drawer-backdrop");
  if (backdrop) {
    backdrop.classList.remove("visible");
    backdrop.hidden = true;
  }
  updateDrawerA11y();
}

function toggleDeckDrawer() {
  if (deckDrawerOpen) closeDeckDrawer();
  else openDeckDrawer();
}

async function loadCards() {
  const grid = document.getElementById("grid");
  grid.innerHTML = '<div class="placeholder"><span class="spinner"></span> Loading cards…</div>';

  for (const path of ['/api/cards', '/catalog-fallback.json']) {
    try {
      const response = await fetch(path, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) continue;
      const data = await response.json();
      if (!data.decks || !Array.isArray(data.resources)) continue;
      allCards = data;
      document.getElementById('catalog-status').hidden = !data.stale;
      break;
    } catch {
      // Fall back to the bundled catalog.
    }
  }
  if (!allCards) {
    grid.innerHTML = '<div class="placeholder error"><strong>Couldn\'t load cards</strong></div>';
    return;
  }

  if (modesEnabled) {
    await accountReady;
    restoreWorkingState(atlasAccount());
    if (!document.body.dataset.atlasPage && entryMode) {
      const prevMode = mode;
      mode = entryMode;
      syncSortForMode(prevMode, mode);
    }
    restoreDeck(savedDecks[mode]); renderMode();
  }
  renderFilterRow();
  renderGrid();
  renderSidebar({persist: false});
  return allCards;
}

function setPacksVisible(visible) {
  packsActive=visible;
  factionMenu.hidden = visible || isResourceTab();
  factionMenu.open = false;
  document.body.dataset.experience=visible?'packs':'cards';
  document.getElementById('packs-view').hidden=!visible;
  document.getElementById('filter-row').hidden=visible;
  document.getElementById('grid-wrap').hidden=visible;
  document.querySelector('.packs-link')?.classList.toggle('active',visible);
  document.querySelector('.packs-link')?.setAttribute('aria-current',visible?'page':'false');
  packsController?.setActive(visible);
  renderNavTabs();
}
async function showPacks() {
  if (modesEnabled && !allCards) await catalogReady;
  if (!tournamentContext && modesEnabled && mode !== 'pack') setMode('pack', false);
  if (packsOpened >= maxLimitedPacks()) { switchTab(activeTab); return; }
  closeDeckDrawer(); modeMenu.close(); hidePreview(); hoveredCard=null;
  setPacksVisible(true);
  const nextPackFn = tournamentContext?.mode === 'pack' ? tournamentContext.openPack : null;
  const sourceId = tournamentContext?.mode === 'pack' ? tournamentContext.eventId : null;
  const packOptions = {
    getNextPack: nextPackFn,
    getProgress: () => ({ opened: packsOpened, total: maxLimitedPacks() }),
    getPool: () => ({ inventory, cardsByPath }),
    onBuildDeck: () => switchTab('All'),
    onCopyPool: copyOpenedPool,
  };
  if(!packsLoading) {
    packsControllerSourceId = sourceId;
    packsLoading=import('./packs/src/main.js').then(({mountPacks})=>{
      packsController=mountPacks(
        document.getElementById('packs-view'),
        catalogReady,
        acquireCards,
        () => packsOpened < maxLimitedPacks(),
        attachPreviewListeners,
        packOptions,
      );
      packsController.setActive(packsActive);
    }).catch(()=>{
      document.getElementById('packs-view').textContent='Couldn\'t load packs. Reload to try again.';
      packsLoading=null;
    });
  } else if (packsControllerSourceId !== sourceId) {
    packsControllerSourceId = sourceId;
    await packsLoading;
    if (packsController) await packsController.restart(packOptions);
  }
  await packsLoading;
}

function renderNavTabs() {
  document.querySelectorAll('.nav-tab[data-tab]').forEach(btn => {
    const selected = !packsActive && btn.dataset.tab === activeTab;
    btn.classList.toggle('active', selected);
    btn.setAttribute('aria-current', selected ? 'page' : 'false');
    btn.textContent = btn.dataset.tab === 'All' ? 'Main Deck' : 'Resource Deck';
  });
}

let unmountSearchHelper;
let destroyAtlasPage;

const factionMenu = document.getElementById('factions');
const factionList = document.getElementById('faction-list');
const factionSummary = factionMenu.querySelector('summary');

function closeFactions() {
  factionMenu.open = false;
  factionSummary.focus({ preventScroll: true });
}

document.addEventListener('pointerdown', event => {
  if (!factionMenu.contains(event.target)) factionMenu.open = false;
});
factionMenu.addEventListener('focusout', event => {
  if (event.relatedTarget && !factionMenu.contains(event.relatedTarget)) factionMenu.open = false;
});
factionMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape' && factionMenu.open) closeFactions();
});

for (const faction of factions) {
  const [name, organs] = faction;
  const button = document.createElement('button');
  button.type = 'button';
  const icons = organs ? organs.map(r =>
    `<img class="rtoken filter-pill-icon" src="/tokens/${r.toLowerCase()}.png" alt="${r}">`
  ).join('') : '3+';
  button.innerHTML = `<span>${icons}</span>${name}<strong></strong>`;
  button.addEventListener('click', () => {
    factionFilter = factionFilter === faction ? null : faction;
    activeFilters.clear();
    closeFactions();
    renderFilterRow();
    renderGrid();
  });
  factionList.append(button);
}

function updatePoolFilters(cards) {
  const limited = mode === 'pack' && !isResourceTab();
  factionMenu.hidden = isResourceTab() || packsActive;
  if (factionMenu.hidden) factionMenu.open = false;
  const pool = limited ? cards.filter(card => owned(card) > 0) : cards;
  const count = matches => pool.reduce((sum, card) =>
    sum + (matches(card) ? (limited ? owned(card) : 1) : 0), 0);
  for (const resource of RESOURCES) {
    const button = document.querySelector(`.filter-pill.filter-${resource}`);
    const copies = limited ? count(card => card.resources.includes(resource)) : '';
    button.querySelector('.pool-count').textContent = copies;
    button.setAttribute('aria-label', limited ? `Filter ${resource}, ${copies} in pool` : `Filter ${resource}`);
  }
  if (factionMenu.hidden) return;
  factionSummary.classList.toggle('active', !!factionFilter);
  factionSummary.title = factionFilter ? `${factionFilter[0]} · Select again to clear` : 'Filter by faction';
  factions.forEach((faction, index) => {
    const button = factionList.children[index];
    button.setAttribute('aria-pressed', String(faction === factionFilter));
    button.querySelector('strong').textContent = count(card => matchesFaction(card, faction[1]));
  });
}

function renderFilterRow() {
  const el = document.getElementById("filter-row");
  if (!el) return;
  unmountSearchHelper?.();
  el.innerHTML = "";

  const pillGroup = document.createElement("div");
  pillGroup.className = "filter-pills";

  RESOURCES.forEach(resource => {
    const btn = document.createElement("button");
    btn.className = "filter-pill filter-" + resource + ((factionFilter ? factionFilter[1]?.includes(resource) : activeFilters.has(resource)) ? " active" : "");
    btn.type = "button";
    btn.title = resource;
    btn.setAttribute("aria-label", `Filter ${resource}`);
    btn.innerHTML =
      `<img class="rtoken filter-pill-icon" src="/tokens/${resource.toLowerCase()}.png" alt="">` +
      `<span class="filter-pill-label">${resource}</span><span class="pool-count"></span>`;
    btn.addEventListener("click", () => {
      factionFilter = null;
      if (activeFilters.has(resource)) activeFilters.delete(resource);
      else activeFilters.add(resource);
      renderFilterRow();
      renderGrid();
    });
    pillGroup.appendChild(btn);
  });

  el.appendChild(pillGroup);

  const exclusiveLabel = document.createElement("label");
  exclusiveLabel.className = "exclusive-toggle";
  const exclusiveCheck = document.createElement("input");
  exclusiveCheck.type = "checkbox";
  exclusiveCheck.checked = !!factionFilter || exclusiveFilter;
  exclusiveCheck.addEventListener("change", e => {
    exclusiveFilter = e.target.checked;
    if (factionFilter) {
      activeFilters = new Set(factionFilter[1] ?? []);
      factionFilter = null;
      renderFilterRow();
    }
    renderGrid();
  });
  exclusiveLabel.appendChild(exclusiveCheck);
  exclusiveLabel.title = "Exact resource match";
  const exclusiveText = document.createElement("span");
  exclusiveText.className = "exclusive-label";
  exclusiveText.textContent = "Exact";
  exclusiveLabel.appendChild(exclusiveText);
  el.appendChild(exclusiveLabel);

  const searchWrap = document.createElement("div");
  searchWrap.className = "search-wrap";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.id = "search-input";
  searchInput.placeholder = "Search cards";
  searchInput.setAttribute("aria-label", "Search cards");
  searchInput.value = searchQuery;
  searchInput.addEventListener("input", e => {
    searchQuery = e.target.value;
    searchPredicate = compileCardSearch(searchQuery, searchDeckContext);
    renderGrid();
  });
  searchWrap.appendChild(searchInput);
  el.appendChild(searchWrap);

  el.insertAdjacentHTML("beforeend", `
    <div id="card-sort">
      <button id="card-sort-toggle" type="button" aria-haspopup="menu" aria-controls="card-sort-menu" aria-expanded="false">
        <svg class="sort-direction" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10m-4-4 4 4 4-4"/></svg>
        <span></span>
        <svg class="mode-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
      </button>
      <div id="card-sort-menu" role="menu" aria-label="Sort cards" hidden>
        ${Object.entries(CARD_SORTS).map(([value, label]) => `
          <button type="button" role="menuitemradio" tabindex="-1" data-sort="${value}">
            ${label}
          </button>
        `).join("")}
      </div>
    </div>
  `);
  wireCardSort(el.querySelector("#card-sort"));

  const searchableCards = isResourceTab() ? allCards.resources : MAIN_GROUPS.flatMap(folder => allCards.decks[folder] ?? []);
  unmountSearchHelper = mountSearchHelper(searchInput, searchableCards);
}

function wireCardSort(root) {
  const toggle = root.querySelector("#card-sort-toggle");
  const directionIcon = toggle.querySelector(".sort-direction");
  const menu = root.querySelector("#card-sort-menu");
  const options = [...menu.querySelectorAll("[data-sort]")];
  const visibleOptions = () => options.filter(option => !option.hidden);

  function updateSelection() {
    const allowed = new Set(availableSortsForMode(mode));
    if (!allowed.has(cardSort)) {
      cardSort = mode === "pack" ? "amount" : "resource";
      cardSortReversed = false;
    }
    options.forEach(option => {
      option.hidden = !allowed.has(option.dataset.sort);
      option.setAttribute("aria-checked", String(option.dataset.sort === cardSort));
    });
    const label = CARD_SORTS[cardSort];
    const [defaultDirection, reverseDirection] = CARD_SORT_DIRECTIONS[cardSort];
    const direction = cardSortReversed ? reverseDirection : defaultDirection;
    const defaultDescending = DEFAULT_DESCENDING_SORTS.has(cardSort);
    directionIcon.classList.toggle("ascending", defaultDescending === cardSortReversed);
    toggle.querySelector("span").textContent = label;
    toggle.setAttribute("aria-label", `Sort cards: ${label}, ${direction}`);
  }

  function setOpen(open) {
    menu.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      const active = visibleOptions().find(option => option.dataset.sort === cardSort) || visibleOptions()[0];
      active?.focus();
    }
  }

  updateSortControl = updateSelection;
  updateSelection();
  toggle.addEventListener("click", () => setOpen(menu.hidden));
  root.addEventListener("focusout", event => {
    if (!root.contains(event.relatedTarget)) setOpen(false);
  });
  menu.addEventListener("click", event => {
    const option = event.target.closest("[data-sort]");
    if (!option || option.hidden) return;
    cardSortReversed = option.dataset.sort === cardSort && !cardSortReversed;
    cardSort = option.dataset.sort;
    updateSelection();
    toggle.focus();
    setOpen(false);
    renderGrid();
  });
  root.addEventListener("keydown", event => {
    const shown = visibleOptions();
    const index = shown.indexOf(document.activeElement);
    const last = shown.length - 1;
    switch (event.key) {
      case "Escape":
        if (menu.hidden) return;
        toggle.focus();
        setOpen(false);
        break;
      case "ArrowDown":
      case "ArrowUp": {
        if (menu.hidden) setOpen(true);
        else shown[(index + (event.key === "ArrowDown" ? 1 : last)) % shown.length]?.focus();
        break;
      }
      case "Home":
      case "End":
        if (menu.hidden) return;
        shown[event.key === "Home" ? 0 : last]?.focus();
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
}

function loadStarterDeck(deckName) {
  if (mode !== 'normal') return;
  if (packsActive) switchTab('All');
  const starter = STARTER_DECKS[deckName];
  if (!starter || !allCards) return;

  pushUndoSnapshot();
  restoreDeck({ main: starter.main, resource: starter.resource });

  clearAtlasLink();
  if (activeTab !== "All") switchTab("All");
  else { renderGrid(); renderSidebar(); }
  const mainCount = Object.values(myDeck).reduce((sum, entry) => sum + entry.count, 0);
  const resCount = Object.values(resourceCounts).reduce((sum, count) => sum + count, 0);
  showToast(`Loaded ${starter.title} (${mainCount} main, ${resCount} resource)`, "success");
  if (document.getElementById('starter-decks')) {
    const heading = document.getElementById('sidebar-title');
    heading.setAttribute('tabindex', '-1');
    heading.focus({preventScroll: true});
  }
}

function switchTab(tab) {
  const returning = packsActive && tab === activeTab;
  if(document.getElementById('packs-view'))setPacksVisible(false);
  if(returning)return;

  activeTab = tab;
  searchQuery = "";
  searchPredicate = null;
  activeFilters.clear();
  factionFilter = null;
  const searchInput = document.getElementById("search-input");
  if (searchInput) searchInput.value = "";
  renderNavTabs();
  renderFilterRow();
  renderGrid();
  renderSidebar();
}

function isResourceTab() {
  return activeTab === "Resource";
}

function isSearchActive() {
  return searchQuery.trim() !== "" || activeFilters.size > 0;
}

function matchesFilter(card) {
  if (searchPredicate && !searchPredicate(card)) return false;

  if (factionFilter) return matchesFaction(card, factionFilter[1]);
  let filterMatch = true;
  if (activeFilters.size > 0) {
    filterMatch = exclusiveFilter
      ? card.resources.length === activeFilters.size && card.resources.every(r => activeFilters.has(r))
      : card.resources.length > 0 && card.resources.every(r => activeFilters.has(r));
  }
  return filterMatch;
}

function renderGrid() {
  const grid = document.getElementById("grid");
  grid.innerHTML = "";

  if (factionFilter && isResourceTab()) {
    factionFilter = null;
    renderFilterRow();
  }
  const allMainCards = MAIN_GROUPS.flatMap(folder => allCards.decks[folder] ?? []);
  updatePoolFilters(allMainCards);
  if (isResourceTab()) {
    renderResourceGrid(grid);
    return;
  }

  const filtered = allMainCards.filter(c => owned(c) > 0).filter(matchesFilter);
  const cards = sortCatalogCards(filtered, { sort: cardSort, reversed: cardSortReversed, getOwned: owned });

  updateResultsCount(cards.length);

  if (!cards.length) {
    grid.innerHTML = mode === 'pack' && !Object.keys(inventory).length ? '<div class="placeholder"><strong>No cards yet</strong><button class="open-owned-pack">Open a pack</button></div>' : '<div class="placeholder"><strong>No cards found</strong></div>';
    grid.querySelector('.open-owned-pack')?.addEventListener('click', showPacks);
    return;
  }

  cards.forEach(card => grid.appendChild(createMainCardSlot(card)));
}

function createMainCardSlot(card) {
  const entry = myDeck[card.url];
  const count = entry?.count ?? 0;
  const isMaxed = count >= Math.min(mainLimit(), owned(card));
  const slot = createCardPicker(card, isMaxed, addCard, () => removeCard(card.url));

  const img = document.createElement("img");
  img.crossOrigin = "anonymous";
  img.src = card.url;
  prepCardImage(img, card.name);
  slot.appendChild(img);
  if (mode === 'pack') {
    const ownedBadge = document.createElement('span'); ownedBadge.className = 'owned-badge';
    ownedBadge.textContent = Number.isFinite(owned(card)) ? `${owned(card)} owned` : 'Unlimited'; slot.appendChild(ownedBadge);
  }

  if (count > 0) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = count;
    slot.appendChild(badge);
  }

  if (isMaxed) {
    const overlay = document.createElement("span");
    overlay.className = "max-overlay";
    overlay.textContent = "max";
    slot.appendChild(overlay);
  }

  attachPreviewListeners(slot, card);
  return slot;
}

function createCardPicker(card, isMaxed, add, remove) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = isMaxed ? 'card-slot maxed' : 'card-slot';
  button.dataset.cardPath = identity(card);
  button.setAttribute('aria-label', `Add ${card.name} to deck`);
  button.addEventListener('click', event => {
    add(card);
    if (event.detail === 0 && !button.isConnected) {
      document.querySelector(`#grid [data-card-path="${CSS.escape(identity(card))}"]`)?.focus({ preventScroll: true });
    }
  });
  if (remove) {
    button.addEventListener('contextmenu', event => {
      event.preventDefault();
      if (!isTouchPreview()) remove(card);
    });
  }
  return button;
}

function renderResourceGrid(grid) {
  const cards = (allCards?.resources ?? []).filter(c => owned(c) > 0);

  if (!cards.length) {
    grid.innerHTML = mode === 'pack' && packsOpened < maxLimitedPacks() ? '<div class="placeholder"><strong>No resource cards yet</strong><button class="open-owned-pack">Open a pack</button></div>' : '<div class="placeholder"><strong>No resource cards</strong></div>';
    grid.querySelector('.open-owned-pack')?.addEventListener('click', showPacks);
    updateResultsCount(0);
    return;
  }

  const filtered = sortCatalogCards(
    isSearchActive() ? cards.filter(matchesFilter) : cards,
    { sort: cardSort, reversed: cardSortReversed, getOwned: owned },
  );
  updateResultsCount(filtered.length);

  if (!filtered.length) {
    grid.innerHTML = '<div class="placeholder"><strong>No matching cards</strong></div>';
    return;
  }

  filtered.forEach(card => {
    const count = resourceCounts[card.url] ?? 0;
    const isMaxed = count >= Math.min(resourceLimit(card), owned(card));

    const slot = createCardPicker(card, isMaxed, addResourceCard, () => removeResourceCard(card.url));

    const img = document.createElement("img");
    img.crossOrigin = "anonymous";
    img.src = card.url;
    prepCardImage(img, card.name);
    slot.appendChild(img);
    if (mode === 'pack') {
      const ownedBadge = document.createElement('span'); ownedBadge.className = 'owned-badge';
      ownedBadge.textContent = Number.isFinite(owned(card)) ? `${owned(card)} owned` : 'Unlimited'; slot.appendChild(ownedBadge);
    }

    if (count > 0) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = count;
      slot.appendChild(badge);
    }

    if (isMaxed) {
      const overlay = document.createElement("span");
      overlay.className = "max-overlay";
      overlay.textContent = "max";
      slot.appendChild(overlay);
    }

    attachPreviewListeners(slot, card);
    grid.appendChild(slot);
  });
}

function addCard(card) {
  const total = Object.values(myDeck).reduce((s, e) => s + e.count, 0);
  const entry = myDeck[card.url];
  const copies = entry?.count ?? 0;

  if (copies >= owned(card)) { showWarning('All owned copies are in your deck.'); return; }
  if (copies >= mainLimit()) {
    showWarning(`max ${MAX_COPIES} copies per card`);
    return;
  }
  if (total >= mainDeckSize()) {
    showWarning(`deck full - max ${mainDeckSize()} cards`);
    return;
  }

  pushUndoSnapshot();
  if (entry) entry.count++;
  else myDeck[card.url] = { ...card, count: 1 };

  clearAtlasLink();
  renderGrid();
  renderSidebar();
}

function removeCard(cardUrl) {
  const entry = myDeck[cardUrl];
  if (!entry) return;
  pushUndoSnapshot();
  if (entry.count > 1) entry.count--;
  else delete myDeck[cardUrl];
  clearAtlasLink();
  if (!isResourceTab()) renderGrid();
  renderSidebar();
}

function addResourceCard(card) {
  const total = Object.values(resourceCounts).reduce((s, c) => s + c, 0);
  const count = resourceCounts[card.url] ?? 0;

  if (count >= owned(card)) { showWarning('All owned copies are in your deck.'); return; }
  if (mode === 'normal' && card.resourceType === "peculiar" && count >= RESOURCE_MAX_PECULIAR) {
    showWarning(`max ${RESOURCE_MAX_PECULIAR} copies of a peculiar card`);
    return;
  }
  if (total >= resourceDeckSize()) {
    showWarning(`resource deck full - max ${resourceDeckSize()} cards`);
    return;
  }

  pushUndoSnapshot();
  resourceCounts[card.url] = count + 1;
  clearAtlasLink();
  renderGrid();
  renderSidebar();
}

function removeResourceCard(cardUrl) {
  if ((resourceCounts[cardUrl] ?? 0) === 0) return;
  pushUndoSnapshot();
  resourceCounts[cardUrl]--;
  if (resourceCounts[cardUrl] === 0) delete resourceCounts[cardUrl];
  clearAtlasLink();
  if (isResourceTab()) renderGrid();
  renderSidebar();
}

function resourceIcon(resource) {
  return `<img class="rtoken" src="/tokens/${resource.toLowerCase()}.png" alt="${resource}" title="${resource}">`;
}

function deckResourceCost() {
  const totals = { Blood: 0, Heart: 0, Brain: 0, Soul: 0, Eye: 0 };
  for (const entry of Object.values(myDeck)) {
    if (!entry.cost) continue;
    for (const [res, n] of Object.entries(entry.cost)) {
      if (res in totals) totals[res] += n * entry.count;
    }
  }
  return totals;
}

function renderCardTypeChips() {
  let creations = 0;
  let schemes = 0;
  for (const { type, count } of Object.values(myDeck)) {
    if (type === "Creation" || type === "Creation?") creations += count;
    if (type === "Scheme") schemes += count;
  }

  return [
    { count: creations, name: "Creation", icon: mdiGraveStone },
    { count: schemes, name: "Scheme", icon: mdiLightningBolt },
  ].map(({ count, name, icon }) => {
    const label = `${count} ${name}${count === 1 ? "" : "s"}`;
    return `<span class="deck-type-chip" role="img" aria-label="${label}" data-tooltip="${label}" tabindex="0">
      <svg class="deck-type-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg>${count}</span>`;
  }).join("");
}

function renderBreakdown(prefixLabel) {
  const breakdown = document.getElementById("deck-breakdown");
  const totals = deckResourceCost();
  const present = RESOURCES.filter(r => totals[r] > 0);

  if (!present.length) {
    breakdown.innerHTML = "";
    breakdown.style.display = "none";
    return;
  }

  const chips = present
    .map(r => `<span class="breakdown-chip">${resourceIcon(r)}${totals[r]}</span>`)
    .join("");
  breakdown.innerHTML = (prefixLabel ? `<span class="breakdown-label">${prefixLabel}</span>` : "") + chips;
  breakdown.style.display = "flex";
}

function renderSidebar({persist = true} = {}) {
  const emptyDeck = !Object.keys(myDeck).length && !Object.keys(resourceCounts).length;
  const saveButton = document.getElementById('save-current-deck');
  saveButton.textContent = tournamentContext ? 'Save a copy' : 'Save deck';
  saveButton.disabled =
    emptyDeck && !(mode === 'pack' && Object.keys(inventory).length);
  const shareBtn = document.getElementById('share-btn');
  if (shareBtn) shareBtn.disabled = emptyDeck;
  const clearBtn = document.getElementById('clear-btn');
  if (clearBtn) {
    clearBtn.disabled = isResourceTab()
      ? !Object.keys(resourceCounts).length
      : !Object.keys(myDeck).length;
  }
  renderStarters();
  if (persist) saveState();
  if (isResourceTab()) {
    document.getElementById("deck-type-counts").hidden = true;
    renderResourceSidebar();
  } else {
    renderDeckSidebar();
  }

  renderNavTabs();
}

function renderDeckSidebar() {
  const total = Object.values(myDeck).reduce((s, e) => s + e.count, 0);

  document.getElementById("sidebar-title").textContent = "Main deck";
  const typeCounts = document.getElementById("deck-type-counts");
  typeCounts.innerHTML = renderCardTypeChips();
  typeCounts.hidden = false;

  const totalEl = document.getElementById("card-total");
  totalEl.textContent = `${total} / ${mainDeckSize()} card${total !== 1 ? "s" : ""}`;
  totalEl.className = total >= mainDeckSize() ? "at-max" : "";

  document.getElementById("export-btn").disabled = total === 0;
  document.getElementById("export-btn").hidden = false;
  document.getElementById("export-resource-btn").hidden = true;

  updateDeckProgress(total, mainDeckSize());
  updateDeckEmpty(total === 0);
  updateDeckFab(total);

  renderBreakdown();
  renderDeckGroupBar(total > 0);

  const list = document.getElementById("deck-list");
  list.innerHTML = "";
  const groups = groupDeckEntries(Object.values(myDeck), deckGroupMode);
  for (const group of groups) {
    if (group.label) {
      const heading = document.createElement("div");
      heading.className = "deck-group-header";
      if (group.icon) {
        const icon = document.createElement("img");
        icon.className = "rtoken";
        icon.src = group.icon;
        icon.alt = "";
        heading.appendChild(icon);
      }
      const labelEl = document.createElement("span");
      labelEl.className = "deck-group-label";
      labelEl.textContent = group.label;
      const countEl = document.createElement("span");
      countEl.className = "deck-group-count";
      countEl.textContent = String(group.count);
      heading.append(labelEl, countEl);
      list.appendChild(heading);
    }
    group.cards.forEach(entry => {
      list.appendChild(makeDeckRow(
        entry,
        entry.count,
        () => removeCard(entry.url),
        () => addCard(entry),
      ));
    });
  }
}

function renderResourceSidebar() {
  const resTotal = Object.values(resourceCounts).reduce((s, c) => s + c, 0);
  const isComplete = resTotal === resourceDeckSize();

  document.getElementById("sidebar-title").textContent = "Resource deck";

  const totalEl = document.getElementById("card-total");
  totalEl.textContent = `${resTotal} / ${resourceDeckSize()} cards`;
  totalEl.className = isComplete ? "complete" : "";

  document.getElementById("export-btn").hidden = true;
  const resExportBtn = document.getElementById("export-resource-btn");
  resExportBtn.hidden = false;
  resExportBtn.disabled = !isComplete;

  updateDeckProgress(resTotal, resourceDeckSize());
  updateDeckEmpty(resTotal === 0);
  updateDeckFab(resTotal);

  renderBreakdown("main deck:");
  renderDeckGroupBar(false);

  const list = document.getElementById("deck-list");
  list.innerHTML = "";
  const resourceCards = allCards?.resources ?? [];
  resourceCards.forEach(card => {
    const count = resourceCounts[card.url] ?? 0;
    if (count === 0) return;
    list.appendChild(makeDeckRow(
      card,
      count,
      () => removeResourceCard(card.url),
      () => addResourceCard(card),
    ));
  });
}

function makeDeckRow(card, count, onMinus, onPlus) {
  const row = document.createElement("div");
  row.className = "deck-row";

  const img = document.createElement("img");
  img.crossOrigin = "anonymous";
  img.src = card.url;
  prepCardImage(img, card.name);

  const name = document.createElement("span");
  name.className = "deck-row-name";
  name.textContent = card.name;

  const minus = document.createElement("button");
  minus.textContent = "−";
  minus.setAttribute("aria-label", "Remove one copy");
  minus.addEventListener("click", onMinus);

  const countSpan = document.createElement("span");
  countSpan.className = "count";
  countSpan.textContent = count;

  const plus = document.createElement("button");
  plus.textContent = "+";
  plus.setAttribute("aria-label", "Add one copy");
  plus.addEventListener("click", onPlus);

  const controls = document.createElement("div");
  controls.className = "deck-row-controls";
  controls.append(minus, countSpan, plus);

  row.append(img, name, controls);
  attachPreviewListeners(row, card);
  return row;
}

async function buildAtlasBlob(imageUrls, backUrl = null) {
  const maxSlots = ATLAS_COLS * ATLAS_ROWS;
  const flat = imageUrls.slice();
  if (flat.length > maxSlots - 1) flat.length = maxSlots - 1;

  const imgs = flat.map(url => Object.assign(new Image(), { crossOrigin: "anonymous", src: url }));
  const backImg = backUrl ? Object.assign(new Image(), { crossOrigin: "anonymous", src: backUrl }) : null;

  const all = [...imgs, ...(backImg ? [backImg] : [])];
  await Promise.all(all.map(i => i.decode()));
  const cardW = imgs[0].naturalWidth;
  const cardH = imgs[0].naturalHeight;

  const atlas = document.createElement("canvas");
  atlas.width  = ATLAS_COLS * cardW;
  atlas.height = ATLAS_ROWS * cardH;
  const ctx = atlas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, atlas.width, atlas.height);

  imgs.forEach((img, i) => {
    ctx.drawImage(img, (i % ATLAS_COLS) * cardW, Math.floor(i / ATLAS_COLS) * cardH, cardW, cardH);
  });

  if (backImg) {
    const last = maxSlots - 1;
    ctx.drawImage(backImg, (last % ATLAS_COLS) * cardW, Math.floor(last / ATLAS_COLS) * cardH, cardW, cardH);
  }

  const blob = await new Promise(resolve => atlas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob || blob.size === 0 || blob.size > MAX_ATLAS_UPLOAD_BYTES) {
    throw new Error("The atlas is too large to upload.");
  }
  return blob;
}

function showAtlasLink(url) {
  const row = document.getElementById("atlas-link-row");
  document.getElementById("atlas-link-input").value = url;
  row.style.display = "flex";
}

function clearAtlasLink() {
  const row = document.getElementById("atlas-link-row");
  row.style.display = "none";
  document.getElementById("atlas-link-input").value = "";
  const download = document.getElementById("atlas-download");
  download.hidden = true;
  download.onclick = null;
}

async function copyOpenedPool() {
  const cards = [...Object.values(allCards.decks).flat(), ...allCards.resources];
  const names = new Map(cards.map(card => [identity(card), card.name]));
  const pool = Object.entries(inventory)
    .map(([path, count]) => ({ name: names.get(path) ?? path, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const text = pool.map(({ name, count }) => `${count}× ${name}`).join("\n");

  try {
    if (await copyText(text) === false) throw new Error("Clipboard unavailable");
    showToast("Opened pool copied", "success");
  } catch {
    showWarning("Couldn't copy opened pool.");
  }
}

async function checkCurrentCards(catalog) {
  const headers = catalog?.sha && !catalog.stale ? { 'If-None-Match': `"${catalog.sha}"` } : {};
  const response = await fetch('/api/cards?current=1', { headers, cache: 'no-store', signal: AbortSignal.timeout(10000) })
    .catch(() => null);
  if (response?.status === 304) return;
  if (!response) throw new Error('Reconnect to verify the latest cards.');
  if (!response.ok) throw new Error('Could not verify the latest cards. Reconnect and try again.');
  const latest = await response.json();
  if (!catalog || catalog.stale || latest.stale || latest.sha !== catalog.sha) {
    throw new Error('Cards have changed. Reload Atlas to use the latest version.');
  }
}

async function uploadAtlasAndCopyLink(imageUrls, backUrl, btnId, sheetName) {
  const btn = btnId ? document.getElementById(btnId) : null;
  const origText = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Uploading…";
  }
  clearAtlasLink();

  let blob;
  try {
    await checkCurrentCards(allCards);
    blob = await buildAtlasBlob(imageUrls, backUrl);
    const res = await fetch("/api/atlas-upload", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: blob,
    });
    const data = await res.json().catch(() => null);
    const url = data?.url;
    if (!res.ok || !url) {
      throw new Error(data?.error || `Atlas upload failed (HTTP ${res.status}).`);
    }

    if (btn) showAtlasLink(url);
    const copied = await copyText(url).catch(() => false);
    if (btn) btn.textContent = copied === false ? "Link ready" : "Link copied!";
    showToast(copied === false ? `Atlas link ready: ${url}` : "Atlas link copied to clipboard", "success");
    return { url, copied: copied !== false };
  } catch (e) {
    console.error(e);
    if (blob) {
      downloadAtlas(blob, btnId, sheetName);
      if (btn) {
        const download = document.getElementById("atlas-download");
        download.onclick = () => downloadAtlas(blob, btnId, sheetName);
        download.hidden = false;
        btn.textContent = "Downloaded";
      }
      showToast("Upload failed - downloaded sheet image instead.", "warning");
      return { downloaded: true };
    }
    if (btn) btn.textContent = "Upload failed";
    showToast(e.message || "Atlas upload failed.", "warning");
  } finally {
    if (btn) setTimeout(() => { btn.textContent = origText; btn.disabled = false; }, 2000);
  }
}

function downloadAtlas(blob, btnId, sheetName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const name = sheetName ?? (btnId === 'export-resource-btn' ? 'resource-atlas' : 'atlas');
  link.download = `${name}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportAtlas() {
  const flat = [];
  for (const entry of Object.values(myDeck)) {
    for (let i = 0; i < entry.count; i++) flat.push(entry.url);
  }
  if (!flat.length) return;
  await uploadAtlasAndCopyLink(flat, allCards?.backs?.main ?? null, "export-btn");
}

async function exportResourceAtlas() {
  const flat = [];
  const resourceCards = allCards?.resources ?? [];
  resourceCards.forEach(card => {
    const count = resourceCounts[card.url] ?? 0;
    for (let j = 0; j < count; j++) flat.push(card.url);
  });
  if (!flat.length) return;
  await uploadAtlasAndCopyLink(flat, allCards?.backs?.resource ?? null, "export-resource-btn");
}

// Card preview (Z / Alt + hover on desktop, long-press modal on touch)

const LONG_PRESS_MS = 200;
const LONG_PRESS_MOVE_TOLERANCE = 14;

function isTouchPreview() {
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

function prepCardImage(img, alt = "") {
  img.draggable = false;
  img.alt = alt;
  img.setAttribute("draggable", "false");
  img.addEventListener("dragstart", e => e.preventDefault());
}

function blockNativeImageMenu(el) {
  el.addEventListener("contextmenu", e => e.preventDefault());
}

let hoveredCard = null;
let mouseX = 0, mouseY = 0;
const previewKeysHeld = new Set(); // hold Z or Alt to preview the hovered card

const PREVIEW_SIZE_MIN = 20; // vh
const PREVIEW_SIZE_MAX = 90; // vh
const PREVIEW_SIZE_DEFAULT = 60; // vh
let previewSizeVh = PREVIEW_SIZE_DEFAULT;

const previewEl = document.createElement("div");
previewEl.id = "card-preview";
const previewCardFrame = document.createElement("div");
previewCardFrame.className = "preview-card-frame";
const previewImg = document.createElement("img");
const previewDetails = document.createElement("div");
previewDetails.className = "preview-details";
previewCardFrame.append(previewImg);
previewEl.append(previewCardFrame, previewDetails);
document.body.appendChild(previewEl);

const previewModal = document.createElement("div");
previewModal.id = "preview-modal";
previewModal.setAttribute("role", "dialog");
previewModal.setAttribute("aria-modal", "true");
previewModal.setAttribute("aria-hidden", "true");
previewModal.innerHTML = `
  <div class="preview-modal-backdrop"></div>
  <div class="preview-modal-panel">
    <button type="button" class="preview-modal-close" aria-label="Close preview">×</button>
    <div class="preview-modal-body">
      <div class="preview-modal-art" role="img" aria-label="Card art"></div>
      <div class="preview-details"></div>
    </div>
  </div>
`;
document.body.appendChild(previewModal);

const previewModalArt = previewModal.querySelector(".preview-modal-art");
const previewModalDetails = previewModal.querySelector(".preview-modal-body .preview-details");

blockNativeImageMenu(previewModal);
blockNativeImageMenu(previewModal.querySelector(".preview-modal-panel"));

function showMobilePreview(card) {
  const host = [...document.querySelectorAll("dialog[open]")].at(-1) || document.body;
  if (previewModal.parentElement !== host) host.appendChild(previewModal);
  const label = card.name ?? "Card preview";
  previewModalArt.style.backgroundImage = `url("${card.url}")`;
  previewModalArt.setAttribute("aria-label", label);
  previewModalDetails.innerHTML = renderCardDetails(card);
  previewModal.classList.add("open");
  previewModal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function hideMobilePreview() {
  previewModal.classList.remove("open");
  previewModal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
  if (previewModal.parentElement !== document.body) document.body.appendChild(previewModal);
}

previewModal.querySelector(".preview-modal-backdrop").addEventListener("click", hideMobilePreview);
previewModal.querySelector(".preview-modal-close").addEventListener("click", hideMobilePreview);

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (previewModal.classList.contains("open")) hideMobilePreview();
  else if (deckDrawerOpen) closeDeckDrawer();
});

function previewKeyName(key) {
  if (key === "z" || key === "Z") return "z";
  if (key === "Alt") return "alt";
  return null;
}

document.addEventListener("mousemove", e => {
  mouseX = e.clientX;
  mouseY = e.clientY;
  if (previewEl.classList.contains("visible")) positionPreview();
});

document.addEventListener("keydown", e => {
  if (e.ctrlKey || e.metaKey) return;
  const key = previewKeyName(e.key);
  if (!key || e.shiftKey || previewKeysHeld.has(key)) return;
  if (key === 'z' && e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
  previewKeysHeld.add(key);
  e.preventDefault();
  if (hoveredCard) showPreview(hoveredCard);
});

document.addEventListener("keyup", e => {
  const key = previewKeyName(e.key);
  if (!key) return;
  previewKeysHeld.delete(key);
  if (previewKeysHeld.size === 0) hidePreview();
});

// Releasing a key while the window is unfocused (alt-tab) never fires keyup,
// which would leave the preview stuck open; clear it on blur.
window.addEventListener("blur", () => {
  previewKeysHeld.clear();
  hidePreview();
});

document.addEventListener("wheel", e => {
  if (previewKeysHeld.size === 0 || !previewEl.classList.contains("visible")) return;
  e.preventDefault();
  const delta = e.deltaY > 0 ? -3 : 3;
  previewSizeVh = Math.min(PREVIEW_SIZE_MAX, Math.max(PREVIEW_SIZE_MIN, previewSizeVh + delta));
  previewImg.style.height = previewSizeVh + "vh";
  positionPreview();
}, { passive: false });

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Metadata stores resource symbols as <blood>, <brain>, etc.; render them as pips.
const TAG_TO_RESOURCE = { blood: "Blood", brain: "Brain", soul: "Soul", eye: "Eye", heart: "Heart" };

function renderAbilityText(text) {
  return escapeHtml(text).replace(/&lt;(blood|brain|soul|eye|heart)&gt;/g, (_, tag) => {
    return resourceIcon(TAG_TO_RESOURCE[tag]);
  });
}

function renderCardDetails(card) {
  const parts = [`<div class="detail-name">${escapeHtml(card.name)}</div>`];

  let typeline = card.type ? escapeHtml(card.type) : "";
  if (card.subtypes?.length) {
    typeline += ` <span class="detail-sub">| ${escapeHtml(card.subtypes.join(" "))}</span>`;
  }
  if (typeline) parts.push(`<div class="detail-type">${typeline}</div>`);

  if (card.deck !== "corpse" && card.cost && Object.keys(card.cost).length) {
    const pips = RESOURCES
      .filter(r => card.cost[r])
      .map(r => `<span class="cost-pip">${resourceIcon(r)}${card.cost[r]}</span>`)
      .join("");
    if (pips) parts.push(`<div class="detail-cost">${pips}</div>`);
  }

  if (card.might != null && card.vigor != null) {
    parts.push(
      `<div class="detail-stats">` +
      `<span><small>Might:</small> <strong>${card.might}</strong></span>` +
      `<span><small>Vigor:</small> <strong>${card.vigor}</strong></span>` +
      `</div>`
    );
  }

  if (card.abilityText) {
    parts.push(`<div class="detail-ability">${renderAbilityText(card.abilityText)}</div>`);
  }

  const foot = [];
  if (card.artist) foot.push(`art by ${escapeHtml(card.artist)}`);
  if (card.id) foot.push(escapeHtml(card.id));
  if (foot.length) parts.push(`<div class="detail-foot">${foot.join(" · ")}</div>`);

  return parts.join("");
}

function showPreview(card) {
  const host = [...document.querySelectorAll("dialog[open]")].at(-1) || document.body;
  if (previewEl.parentElement !== host) host.appendChild(previewEl);
  const opening = !previewEl.classList.contains("visible");
  previewImg.src = card.url;
  previewImg.style.height = previewSizeVh + "vh";
  previewDetails.innerHTML = renderCardDetails(card);
  previewEl.classList.add("visible");
  if (opening) {
    previewEl.classList.remove("preview-expanded");
    previewDetails.addEventListener("transitionend", onPreviewPanelOpen, { once: true });
  } else {
    previewEl.classList.add("preview-expanded");
  }
  positionPreview();
}

function onPreviewPanelOpen(e) {
  if (e.propertyName !== "transform") return;
  previewEl.classList.add("preview-expanded");
  positionPreview();
}

function hidePreview() {
  previewEl.classList.remove("visible", "preview-expanded");
  if (previewEl.parentElement !== document.body) document.body.appendChild(previewEl);
}

function positionPreview() {
  const pw = previewEl.offsetWidth;
  const ph = previewEl.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const offset = 18;

  let x = mouseX + offset;
  if (x + pw > vw - 10) x = mouseX - pw - offset;

  let y = mouseY - ph / 2;
  if (y < 10) y = 10;
  if (y + ph > vh - 10) y = vh - ph - 10;

  previewEl.style.left = x + "px";
  previewEl.style.top  = y + "px";
}

function attachPreviewListeners(slot, card) {
  blockNativeImageMenu(slot);

  slot.addEventListener("mouseenter", () => {
    hoveredCard = card;
    if (previewKeysHeld.size > 0) showPreview(card);
  });
  slot.addEventListener("mouseleave", e => {
    if (e.relatedTarget && slot.contains(e.relatedTarget)) return;
    if (hoveredCard === card) hoveredCard = null;
    if (previewKeysHeld.size === 0) hidePreview();
  });

  if (!isTouchPreview()) return;

  let pressTimer = null;
  let suppressClick = false;
  let touchStartX = 0;
  let touchStartY = 0;

  slot.addEventListener("touchstart", e => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartX = t.clientX;
    touchStartY = t.clientY;
    suppressClick = false;
    pressTimer = setTimeout(() => {
      suppressClick = true;
      showMobilePreview(card);
      if (navigator.vibrate) navigator.vibrate(12);
    }, LONG_PRESS_MS);
  }, { passive: true });

  slot.addEventListener("touchmove", e => {
    if (!pressTimer || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > LONG_PRESS_MOVE_TOLERANCE) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }, { passive: true });

  const endPress = () => {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  };

  slot.addEventListener("touchend", endPress);
  slot.addEventListener("touchcancel", endPress);

  slot.addEventListener("click", e => {
    if (!suppressClick) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    suppressClick = false;
  }, true);
}

let sharingDeck = false;
async function copyDeckLink() {
  if (sharingDeck) return;
  sharingDeck = true;
  const btn = document.getElementById('share-btn');
  const orig = btn?.textContent || 'Share';
  if (btn) btn.disabled = true;
  let resetTimer = null;

  try {
    let active = deckLibrary?.getActiveShareInfo?.();
    if (active?.deck?.source === 'account' && !active.synced) {
      if (btn) btn.textContent = 'Preparing…';
      await deckLibrary?.syncPending?.();
      active = deckLibrary?.getActiveShareInfo?.();
    }

    let shareUrl = '';
    let earlyCopy = false;
    if (active?.synced && active.deck?.shareToken) {
      shareUrl = `${location.origin}/share/${active.deck.shareToken}`;
      earlyCopy = await copyText(shareUrl).catch(() => false);
      if (active.deck.previewRevision !== active.deck.revision) {
        if (btn) btn.textContent = 'Preparing…';
        await deckLibrary?.ensureActivePreview?.();
      }
    } else {
      const deckObj = {
        mode,
        name: active?.deck?.name || '',
        description: active?.deck?.description || '',
        cover: active?.deck?.cover || null,
        contents: snapshot(),
        packsOpened: mode === 'pack' ? packsOpened : 0,
      };
      if (btn) btn.textContent = 'Preparing…';
      const { uploadStatelessSharePreview } = await import('./shared/deck-preview-card.js');
      const uploaded = await uploadStatelessSharePreview(deckObj, {
        verifyCards: () => checkCurrentCards(allCards),
        cardMeta: path => cardsByPath.get(path) || null,
        artworkByPath: null,
        author: atlasAccount()?.name || null,
      }).catch(() => null);
      shareUrl = buildShareUrl(deckObj, { previewId: uploaded?.id || null });
    }

    if (!shareUrl) return;
    const copied = (await copyText(shareUrl).catch(() => false)) || earlyCopy;
    showToast(copied ? 'Deck link copied' : 'Could not copy link.', copied ? 'success' : 'warning');

    if (btn) {
      btn.textContent = copied ? 'Copied!' : orig;
      resetTimer = setTimeout(() => { btn.textContent = orig; }, 1500);
    }
  } finally {
    sharingDeck = false;
    if (btn) {
      btn.disabled = false;
      if (!resetTimer && btn.textContent === 'Preparing…') btn.textContent = orig;
    }
  }
}

async function saveSharedDeck(deck) {
  if (!deckLibrary) throw Error('My Decks is still loading.');
  await deckLibrary.copyToLibrary(deck);
}

function buildShareUrl(deck, { previewId = null } = {}) {
  if (!deck) return '';
  if (deck.shareToken) return `${location.origin}/share/${deck.shareToken}`;
  const cardLabel = path => cardsByPath.get(path)?.name || path.split('/').pop().replace(/\.(png|jpe?g|webp)$/i, '');
  const encodeSection = section => {
    const entries = Object.entries(section || {}).filter(([, count]) => count > 0);
    return entries.length ? btoa(entries.map(([path, count]) => `${cardLabel(path)}:${count}`).join(';')) : '';
  };
  try {
    const url = new URL('/share', location.origin);
    url.searchParams.set('mode', deck.mode || 'normal');
    const deckEncoded = encodeSection(deck.contents?.main);
    const resEncoded = encodeSection(deck.contents?.resource);
    if (!deckEncoded && !resEncoded) return '';
    if (deckEncoded || deck.mode === 'pack') url.searchParams.set('deck', deckEncoded);
    if (resEncoded) url.searchParams.set('res', resEncoded);
    const name = (deck.name || '').trim();
    if (name && name !== 'Untitled deck') url.searchParams.set('name', name.slice(0, 80));
    const desc = (deck.description || '').trim();
    if (desc) url.searchParams.set('desc', desc.slice(0, 500));
    if (typeof previewId === 'string' && /^[a-f0-9]{24}$/.test(previewId)) {
      url.searchParams.set('p', previewId);
    }
    return url.toString();
  } catch {
    return '';
  }
}

async function openSharedInBuilder(shared) {
  if (!allCards) return;
  if (shared.mode === 'pack') {
    const packSizes = deckSizes('pack');
    const mainCards = MAIN_GROUPS.flatMap(folder => allCards.decks[folder] ?? []);
    const resCards = allCards.resources ?? [];
    const importMain = limitDeck(mainCards, shared.main, inventory, packSizes.main, () => deckCopyLimit('pack', 'main'));
    const importRes = limitDeck(resCards, shared.resource, inventory, packSizes.resource, card => deckCopyLimit('pack', 'resource', card));

    const omissions = [];
    let canImport = false;
    for (const [cards, requested, imported] of [
      [mainCards, shared.main, importMain],
      [resCards, shared.resource, importRes],
    ]) {
      for (const card of cards) {
        const count = requested?.[identity(card)] ?? 0;
        if (!count) continue;
        const kept = imported[card.url] ?? 0;
        if (kept > 0) canImport = true;
        const missing = count - Math.min(count, availableCopies(card, inventory));
        const overLimit = count - missing - kept;
        if (missing || overLimit) {
          const reasons = [];
          if (missing) reasons.push(`${missing} missing`);
          if (overLimit) reasons.push(`${overLimit} over deck limits`);
          omissions.push(`${card.name} (${reasons.join(', ')})`);
        }
      }
    }

    if (!canImport) {
      showWarning('None of these cards are in your opened Limited packs.');
      return;
    }

    const ok = await confirmDialog({
      title: 'Import into Limited deck',
      message: 'Replaces your current Limited deck with copies you own from opened packs.',
      details: omissions.length ? omissions : null,
      confirmLabel: 'Import',
    });
    if (!ok) return;

    deckLibrary?.detachActiveDeck?.();
    applyWorkingDeck({
      mode: 'pack',
      main: shared.main,
      resource: shared.resource,
      inventory: { ...inventory },
      packsOpened,
    });
    showToast('Limited deck imported', 'success');
    return;
  }

  if (deckLibrary && !(await deckLibrary.preserveWorking({
    mode: shared.mode,
    contents: { main: shared.main, resource: shared.resource },
  }))) {
    return;
  }
  deckLibrary?.detachActiveDeck?.();
  applyWorkingDeck({
    mode: shared.mode,
    main: shared.main,
    resource: shared.resource,
    inventory: {},
    packsOpened: 0,
  });
  showToast('Opened in deckbuilder', 'success');
}

function renderTournamentBanner() {
  if (!tournamentContext) return;
  const titleEl = document.getElementById('tournament-banner-title');
  const modeEl = document.getElementById('tournament-banner-mode');
  const metaEl = document.getElementById('tournament-banner-meta');
  const submitBtn = document.getElementById('tournament-submit');
  if (!titleEl || !modeEl || !metaEl || !submitBtn) return;

  const sizes = deckSizes(tournamentContext.mode) || { main: 40, resource: 20 };
  const mainCount = Object.values(myDeck).reduce((sum, entry) => sum + entry.count, 0);
  const resCount = Object.values(resourceCounts).reduce((sum, count) => sum + count, 0);

  titleEl.textContent = tournamentContext.title;
  modeEl.textContent = modeLabel(tournamentContext.mode);
  const parts = [];
  if (tournamentContext.mode === 'pack') {
    parts.push(`${packsOpened} / ${tournamentContext.packCount} packs opened`);
  }
  parts.push(`${mainCount}/${sizes.main} main`, `${resCount}/${sizes.resource} resource`);
  metaEl.textContent = parts.join(' · ');

  submitBtn.disabled = tournamentContext.submitting;
  submitBtn.textContent = tournamentContext.submitting
    ? 'Submitting…'
    : tournamentContext.mode === 'pack'
      ? 'Submit & lock deck'
      : 'Submit deck';
}

function enterTournamentMode({ event, me }) {
  if (!allCards) throw Error('Catalog still loading.');
  const savedPersonal = tournamentContext?.savedPersonal ?? {
    mode,
    inventory: { ...inventory },
    packsOpened,
    myDeck: snapshot(),
    savedDecks: structuredClone(savedDecks),
    activeTab,
  };

  destroyAtlasPage?.();
  destroyAtlasPage = null;
  const page = document.getElementById('atlas-page');
  page.className = '';
  page.replaceChildren();
  page.hidden = true;
  delete document.body.dataset.atlasPage;

  const openPack = async () => {
    const res = await accountRequest(`/api/events/${encodeURIComponent(event.id)}/packs/open`, {
      method: 'POST',
      body: {},
    });
    inventory = res.inventory || {};
    packsOpened = res.packsOpened ?? (packsOpened + 1);
    renderMode();
    renderTournamentBanner();
    renderGrid();
    return res.pack;
  };

  tournamentContext = {
    eventId: event.id,
    title: event.title,
    mode: event.mode,
    packCount: event.packCount ?? 6,
    savedPersonal,
    openPack,
    submitting: false,
  };
  document.body.dataset.tournament = 'true';
  clearUndoHistory();
  document.getElementById('tournament-banner').hidden = false;
  syncHeaderRouteState('/');
  document.title = `${event.title} · Deckbuilder · Lifestitchr Atlas`;

  const prevMode = mode;
  mode = event.mode;
  syncSortForMode(prevMode, mode);
  inventory = event.mode === 'pack' ? { ...(me?.inventory || {}) } : {};
  packsOpened = event.mode === 'pack' ? (me?.packsOpened || 0) : 0;

  let draft;
  try {
    draft = JSON.parse(sessionStorage.getItem(`atlas-tournament-draft:${event.id}`) || 'null');
  } catch {
    draft = null;
  }
  const initialDeck = me?.deck || draft || { main: {}, resource: {} };
  activeTab = 'All';
  restoreDeck(initialDeck);
  clearAtlasLink();
  renderMode();
  renderFilterRow();
  renderGrid();
  renderSidebar({ persist: false });
  renderTournamentBanner();

  if (event.mode === 'pack' && packsOpened === 0) {
    showPacks();
  } else if (packsActive) {
    switchTab('All');
  }
}

function exitTournamentMode({ navigateBack = true } = {}) {
  if (!tournamentContext) return;
  const { eventId, savedPersonal } = tournamentContext;
  tournamentContext = null;
  clearUndoHistory();
  delete document.body.dataset.tournament;
  const banner = document.getElementById('tournament-banner');
  if (banner) banner.hidden = true;

  const prevMode = mode;
  mode = savedPersonal.mode;
  syncSortForMode(prevMode, mode);
  inventory = { ...savedPersonal.inventory };
  packsOpened = savedPersonal.packsOpened;
  savedDecks = structuredClone(savedPersonal.savedDecks);
  activeTab = savedPersonal.activeTab || 'All';

  if (packsActive) setPacksVisible(false);
  if (packsController && packsControllerSourceId !== null) {
    packsControllerSourceId = null;
    packsController.restart({ getNextPack: null });
  }

  restoreDeck(savedPersonal.myDeck);
  clearAtlasLink();
  renderMode();
  renderFilterRow();
  renderGrid();
  renderSidebar({ persist: false });

  if (navigateBack) {
    navigateTo(`/events/${eventId}`);
  }
}

async function submitTournamentDeck() {
  if (!tournamentContext || tournamentContext.submitting) return;
  const sizes = deckSizes(tournamentContext.mode) || { main: 40, resource: 20 };
  const mainCount = Object.values(myDeck).reduce((sum, entry) => sum + entry.count, 0);
  const resCount = Object.values(resourceCounts).reduce((sum, count) => sum + count, 0);
  if (mainCount !== sizes.main || resCount !== sizes.resource) {
    showWarning(`Deck needs ${sizes.main} main (now ${mainCount}) and ${sizes.resource} resource (now ${resCount}).`);
    return;
  }

  if (tournamentContext.mode === 'pack') {
    const left = tournamentContext.packCount - packsOpened;
    const message = left > 0
      ? `${left} unopened ${left === 1 ? 'pack' : 'packs'} left. Lock deck anyway?`
      : `Lock this deck for ${tournamentContext.title}? It can't be edited after submitting.`;
    const ok = await confirmDialog({
      title: 'Submit & lock Limited deck',
      message,
      confirmLabel: 'Submit & lock',
    });
    if (!ok) return;
  }

  tournamentContext.submitting = true;
  renderTournamentBanner();
  try {
    await accountRequest(`/api/events/${encodeURIComponent(tournamentContext.eventId)}/deck`, {
      method: 'PUT',
      body: { deck: snapshot() },
    });
    try { sessionStorage.removeItem(`atlas-tournament-draft:${tournamentContext.eventId}`); } catch {}
    showToast('Deck submitted', 'success');
    exitTournamentMode({ navigateBack: true });
  } catch (error) {
    showWarning(error.message || 'Could not submit tournament deck.');
  } finally {
    if (tournamentContext) {
      tournamentContext.submitting = false;
      renderTournamentBanner();
    }
  }
}

async function exportEventDeckSheet(catalog, section, deck, sheetPrefix = 'tournament') {
  const resource = section === 'resource';
  const cards = resource ? (catalog?.resources || []) : Object.values(catalog?.decks || {}).flat();
  const urls = new Map(cards.map(card => [identity(card), card.url]));
  const images = Object.entries(deck?.[section] ?? {}).flatMap(([path, count]) => Array(count).fill(urls.get(path)));
  if (!images.length || images.some(url => !url)) throw Error('This deck is missing artwork.');
  return await uploadAtlasAndCopyLink(
    images,
    catalog?.backs?.[resource ? 'resource' : 'main'] ?? null,
    null,
    `${sheetPrefix}-${resource ? 'resource' : 'main'}-sheet`,
  );
}

function syncHeaderRouteState(pathname = location.pathname) {
  const route = /^\/(events|decks|admin|share)(?:\/|$)/.exec(pathname)?.[1];
  if (route) document.body.dataset.atlasPage = route;
  else delete document.body.dataset.atlasPage;

  const setCurrent = (id, active) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  };
  setCurrent('atlas-back', !route && !tournamentContext);
  setCurrent('my-decks', route === 'decks');
  setCurrent('atlas-events', route === 'events' || Boolean(tournamentContext));
  setCurrent('cards-admin-link', pathname === '/admin/cards');
  setCurrent('accounts-admin-link', pathname === '/admin/accounts');
  const adminMenu = document.getElementById('atlas-menu');
  if (adminMenu) {
    if (route === 'admin') adminMenu.dataset.active = 'true';
    else delete adminMenu.dataset.active;
  }
  return route;
}

function renderCurrentRoute(catalog) {
  if (tournamentContext) exitTournamentMode({ navigateBack: false });
  destroyAtlasPage?.();
  destroyAtlasPage = null;
  const page = document.getElementById('atlas-page');
  page.className = '';
  page.replaceChildren();
  closeDeckDrawer();
  hidePreview();
  hoveredCard = null;
  const appMenu = document.getElementById('atlas-menu');
  if (appMenu) appMenu.open = false;

  const route = syncHeaderRouteState(location.pathname);
  if (!route) {
    page.hidden = true;
    document.title = 'Lifestitchr Atlas';
    return;
  }
  page.hidden = false;
  mountAtlasPage(catalog);
}

function navigateTo(target, { replace = false } = {}) {
  const url = new URL(target, location.origin);
  if (url.origin !== location.origin) {
    location.assign(url.href);
    return;
  }
  const nextHref = url.pathname + url.search + url.hash;
  const currentHref = location.pathname + location.search + location.hash;
  if (replace) history.replaceState(null, '', nextHref);
  else if (nextHref !== currentHref) history.pushState(null, '', nextHref);
  if (allCards) renderCurrentRoute(allCards);
  else syncHeaderRouteState(url.pathname);
}

async function mountAtlasPage(catalog) {
  const path = location.pathname;
  const type = /^\/(events|decks|admin|share)(?:\/|$)/.exec(path)?.[1];
  if (!type) return;
  await accountReady;
  if (location.pathname !== path) return;
  const page = document.getElementById('atlas-page');
  page.hidden = false;
  page.tabIndex = -1;
  page.focus({ preventScroll: true });
  try {
    if (type === 'decks') {
      document.title = 'My Decks · Lifestitchr Atlas';
      await deckLibrary.showPage(page);
      return;
    }
    if (type === 'events') {
      document.title = 'Tournaments · Lifestitchr Atlas';
      if (atlasAccount()) await deckLibrary?.refresh?.().catch(() => {});
      const { mountEventDashboard } = await import('./shared/event-dashboard.js');
      const dashboard = document.createElement('div');
      page.append(dashboard);
      const controller = mountEventDashboard(dashboard, {
        catalog,
        getSavedDecks: () => deckLibrary?.getSavedDecks?.() || [],
        onBuildDeck: enterTournamentMode,
        onExportDeck: (section, deck) => exportEventDeckSheet(catalog, section, deck),
        onCopyDeck: async deck => {
          await saveSharedDeck(deck);
          showToast('Copied to My Decks', 'success');
        },
        attachPreview: attachPreviewListeners,
        openCardPreview: showMobilePreview,
      });
      destroyAtlasPage = controller.destroy;
      return;
    }
    if (path === '/admin/cards') {
      document.title = 'Card Editor · Lifestitchr Atlas';
      const { mountCardEditor } = await import('./shared/card-editor.js');
      const controller = await mountCardEditor({ root: page });
      destroyAtlasPage = controller?.destroy;
      return;
    }
    if (path === '/admin/accounts') {
      document.title = 'Accounts · Lifestitchr Atlas';
      const { mountAdminAccounts } = await import('./shared/admin-accounts.js');
      destroyAtlasPage = mountAdminAccounts(page);
      return;
    }
    if (type === 'share') {
      document.title = 'Shared Deck · Lifestitchr Atlas';
      await checkCurrentCards(catalog);
      const { mountSharedDeck } = await import('./shared/shared-deck.js');
      await mountSharedDeck(page, {
        path,
        search: location.search,
        currentCatalog: catalog,
        copyDeck: saveSharedDeck,
        exportDeckSheet: (section, contents, deckCatalog) => exportEventDeckSheet(deckCatalog || catalog, section, contents, 'deck'),
        notify: (message, tone) => showToast(message, tone),
        attachPreview: attachPreviewListeners,
        openCardPreview: showMobilePreview,
        onOpenInBuilder: openSharedInBuilder,
      });
    }
  } catch (error) {
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = error.message;
    page.append(message);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  syncHeaderRouteState(location.pathname);
  catalogReady=loadCards();
  const appMenu = document.getElementById('atlas-menu');
  const summary = appMenu.querySelector('summary');
  document.addEventListener('click', event => {
    if (appMenu.open && (!appMenu.contains(event.target) || event.target.closest('.atlas-menu-links a, .atlas-menu-links button'))) {
      appMenu.open = false;
    }
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || link.target === '_blank') return;
    const rawHref = link.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#')) return;
    const url = new URL(link.href, location.origin);
    if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
    const inChrome = link.closest('header, #atlas-page');
    if (!inChrome || !allCards) return;
    if (/^\/(events|decks|admin|share)(?:\/|$)/.test(url.pathname) || url.pathname === '/') {
      event.preventDefault();
      navigateTo(url.pathname + url.search + url.hash);
    }
  });
  window.addEventListener('popstate', () => {
    if (allCards) renderCurrentRoute(allCards);
    else syncHeaderRouteState(location.pathname);
  });
  appMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && appMenu.open) {
      appMenu.open = false;
      summary.focus();
    }
  });
  catalogReady.then(catalog => {
    const cards = catalog ? [...Object.values(catalog.decks).flat(), ...catalog.resources] : [];
    cardsByPath = new Map(cards.map(card => [identity(card), card]));
    const artworkByPath = new Map(cards.map(card => [identity(card), card.url]));
    deckLibrary = mountDeckLibrary({
      backs: catalog.backs,
      verifyCards: () => checkCurrentCards(catalog),
      getWorkingDeck, applyWorkingDeck, artworkByPath, cardsByPath,
      exportDeckSheet: (section, deck) => exportEventDeckSheet(catalog, section, deck, 'deck'),
      buildShareUrl,
      notify: (message, tone) => showToast(message, tone),
      attachPreview: attachPreviewListeners, openCardPreview: showMobilePreview,
      onActiveDeckChange: updateActiveDeckBar,
      onOpen: message => showToast(message, 'success'),
    });
    setSignoutHandler(deckLibrary);
    document.getElementById('active-deck-detach')?.addEventListener('click', () => {
      deckLibrary?.detachActiveDeck?.();
      showToast('Editing as an unsaved deck.', 'info');
    });
    document.addEventListener('atlas-account-change', event => {
      if (tournamentContext) exitTournamentMode({ navigateBack: false });
      const nextKey = event.detail?.id ? `${STORAGE_KEY}:account:${event.detail.id}` : STORAGE_KEY;
      if (!allCards || workingStorageKey === nextKey) return;
      const previousKey = workingStorageKey;
      clearUndoHistory();
      restoreWorkingState(event.detail);
      if (previousKey !== STORAGE_KEY && !event.detail) {
        try { localStorage.removeItem(previousKey); } catch {}
      }
      restoreDeck(savedDecks[mode]);
      if (packsActive) switchTab(activeTab);
      packsController?.restart();
      renderMode();
      renderGrid();
      renderSidebar({ persist: false });
    });
    mountAtlasPage(catalog);
  });
  document.getElementById('tournament-submit')?.addEventListener('click', submitTournamentDeck);
  document.getElementById('tournament-exit')?.addEventListener('click', () => exitTournamentMode({ navigateBack: true }));

  document.getElementById('save-current-deck').addEventListener('click', () => deckLibrary?.showSave({ copyOnly: Boolean(tournamentContext) }));

  document.querySelectorAll(".nav-tab[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelector('.packs-link')?.addEventListener('click', event => {
    event.preventDefault(); showPacks();
  });

  document.querySelectorAll('.starter-deck-option').forEach(button => button.addEventListener('click', () => loadStarterDeck(button.dataset.deck)));

  document.getElementById("share-btn").addEventListener("click", copyDeckLink);
  document.getElementById("analytics-btn")?.addEventListener("click", () => {
    const { main, resource } = snapshot();
    openDeckAnalytics({ main, resource, backs: allCards?.backs,
      cardMeta: path => cardsByPath.get(path) || null,
      attachPreview: attachPreviewListeners, openCardPreview: showMobilePreview });
  });
  document.getElementById("copy-opened-pool").addEventListener("click", copyOpenedPool);
  document.getElementById("export-btn").addEventListener("click", exportAtlas);
  document.getElementById("export-resource-btn").addEventListener("click", exportResourceAtlas);
  document.getElementById("atlas-link-copy").addEventListener("click", () => {
    const url = document.getElementById("atlas-link-input").value;
    if (!url) return;
    copyText(url);
    showToast("Link copied to clipboard", "success");
    const btn = document.getElementById("atlas-link-copy");
    const orig = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = orig; }, 1500);
  });

  document.getElementById('clear-packs-btn')?.addEventListener('click', clearPacks);

  document.getElementById("clear-btn").addEventListener("click", async () => {
    if (isResourceTab()) {
      if (Object.keys(resourceCounts).length === 0) return;
      const ok = await confirmDialog({
        title: "Clear resource deck?",
        message: "Remove all cards from your resource deck?",
        confirmLabel: "Clear",
        danger: true,
      });
      if (!ok) return;
      pushUndoSnapshot();
      resourceCounts = {};
      clearAtlasLink();
      renderGrid();
      renderSidebar();
      showToast("Resource deck cleared", "info", { actionLabel: "Undo", onAction: undoDeck });
    } else {
      if (Object.keys(myDeck).length === 0) return;
      const ok = await confirmDialog({
        title: "Clear main deck?",
        message: "Remove all cards from your main deck?",
        confirmLabel: "Clear",
        danger: true,
      });
      if (!ok) return;
      pushUndoSnapshot();
      myDeck = {};
      clearAtlasLink();
      renderGrid();
      renderSidebar();
      showToast("Deck cleared", "info", { actionLabel: "Undo", onAction: undoDeck });
    }
  });

  document.addEventListener("keydown", event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (document.body.dataset.atlasPage || packsActive) return;
    if (document.querySelector("dialog[open]") || previewModal.classList.contains("open")) return;
    if (event.target?.closest?.("input, textarea, select, [contenteditable]")) return;
    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey) {
      if (!undoStack.length) return;
      event.preventDefault();
      undoDeck();
    } else if (key === "y" || (key === "z" && event.shiftKey)) {
      if (!redoStack.length) return;
      event.preventDefault();
      redoDeck();
    }
  });

  document.getElementById("deck-fab")?.addEventListener("click", toggleDeckDrawer);
  document.getElementById("drawer-backdrop")?.addEventListener("click", closeDeckDrawer);
  document.getElementById("drawer-close")?.addEventListener("click", closeDeckDrawer);

  window.addEventListener("resize", () => {
    if (!isMobileLayout()) closeDeckDrawer();
    updateDrawerA11y();
  });

  updateDrawerA11y();
});

if ('serviceWorker' in navigator && !import.meta.env.DEV) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
