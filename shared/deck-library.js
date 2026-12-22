import './deck-library.css';
import { accountRequest, atlasAccount } from './account-menu.js';
import { RESOURCES } from './catalog.js';
import { DECK_PREVIEW_FORMAT } from './deck-analytics-model.js';
import { renderDeckAnalytics } from './deck-analytics.js';
import { renderDeckSections } from './deck-view.js';
import {
  copyText,
  el as h,
  fallbackCardName,
  flashCopied,
  makeOperationKey,
  modeLabel,
  resetCopied,
  totalCards,
} from './dom.js';
import { clearAccountDeckCache, createLocalDeck, importKey, readAccountDeckState, readLocalDecks, safeLocalStorage, stableDeckContents, writeAccountDeckState, writeLocalDecks } from './local-decks.js';
import { openHandTester } from './hand-tester.js';
import { confirmDialog } from './ui-dialogs.js';

const copy = value => JSON.parse(JSON.stringify(value));
const hasCards = deck => Object.keys(deck?.main || {}).length || Object.keys(deck?.resource || {}).length || Object.keys(deck?.inventory || {}).length;
const cloudLocal = deck => ({
  ...deck, cloudId: deck.id, mode: deck.mode, contents: deck.contents || { main: {}, resource: {} },
  casualPool: deck.casualPool || {}, packsOpened: deck.packsOpened || 0, description: deck.description || '', updatedAt: String(deck.updatedAt || ''),
});
const deckBody = deck => ({
  name: deck.name, mode: deck.mode, description: deck.description || '', cover: deck.cover || null, contents: deck.contents,
  casualPool: deck.casualPool || {}, packsOpened: deck.packsOpened || 0, catalogSha: deck.catalogSha || null,
});
const retryLater = error => !error.status || error.status >= 500 || [401, 403, 408, 429].includes(error.status);

function updatedMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? (value < 1e12 ? value * 1000 : value) : 0;
  const text = String(value || '').trim();
  if (!text) return 0;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    return Number.isFinite(num) ? (num < 1e12 ? num * 1000 : num) : 0;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mountDeckLibrary({
  backs,
  getWorkingDeck,
  applyWorkingDeck,
  artworkByPath,
  cardsByPath = null,
  exportDeckSheet = null,
  buildShareUrl = null,
  notify = null,
  attachPreview = null,
  openCardPreview = null,
  onActiveDeckChange = null,
  onOpen,
  storage,
  fetchAccount = accountRequest,
  getAccount = atlasAccount,
} = {}) {
  const localStorage = storage === undefined ? safeLocalStorage() : storage;
  const library = h('section', { className: 'atlas-panel deck-library', 'aria-labelledby': 'deck-library-title' });
  const title = h('h2', { id: 'deck-library-title', text: 'My Decks' });
  const subtitle = h('span', { className: 'deck-library__subtitle' });
  const status = h('p', { className: 'deck-library__status', role: 'status', 'aria-live': 'polite' });

  const search = h('input', { type: 'search', className: 'deck-library__search', placeholder: 'Search', 'aria-label': 'Search decks' });
  const sort = h('select', { 'aria-label': 'Sort decks' }, [
    h('option', { value: 'recent', text: 'Recent' }),
    h('option', { value: 'name', text: 'Name' }),
  ]);
  const searchRow = h('div', { className: 'deck-library__search-row' }, [search, sort]);

  const modePills = h('div', { className: 'atlas-segmented deck-library__mode-pills', role: 'group', 'aria-label': 'Filter by mode' });
  let activeModeFilter = 'all';
  const modeButtons = [
    ['all', 'All'],
    ['normal', 'Constructed'],
    ['pack', 'Limited'],
    ['anarchy', 'Anarchy'],
  ].map(([value, label]) => {
    const btn = h('button', { type: 'button', text: label, 'aria-pressed': String(value === 'all') });
    btn.dataset.modeFilter = value;
    btn.addEventListener('click', () => {
      activeModeFilter = value;
      for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.modeFilter === value));
      render();
    });
    modePills.append(btn);
    return btn;
  });

  const filters = h('div', { className: 'deck-library__filters' }, [searchRow, modePills]);
  const rows = h('div', { className: 'deck-library__list' });
  const listPane = h('div', { className: 'deck-library__list-pane' }, [filters, rows]);

  const editor = h('section', { className: 'deck-library__editor', hidden: '' });
  const editorArt = h('img', { alt: '' });
  const coverPlaceholder = h('span', { text: 'Change cover', hidden: '' });
  const coverButton = h('button', { type: 'button', className: 'deck-library__editor-art', 'aria-label': 'Change cover', hidden: '' }, [editorArt, coverPlaceholder]);
  const editorHeading = h('h3', { className: 'deck-library__editor-heading' });
  const nameInput = h('input', { className: 'deck-library__name-input', maxlength: '80', 'aria-label': 'Deck name', hidden: '' });
  const heroTitleRow = h('div', { className: 'deck-library__hero-title-row' }, [editorHeading, nameInput]);
  const editorMeta = h('div', { className: 'deck-library__hero-meta' });
  const breakdownStrip = h('div', { className: 'deck-view__breakdown', hidden: '' });

  const openButton = h('button', { type: 'button', className: 'atlas-primary', text: 'Open in builder' });
  const copyLinkButton = h('button', { type: 'button', className: 'atlas-ghost', text: 'Copy link' });
  const testHandMenuBtn = h('button', { type: 'button', role: 'menuitem', text: 'Test hand' });
  const duplicateMenuBtn = h('button', { type: 'button', role: 'menuitem', text: 'Duplicate' });
  const versionsMenuBtn = h('button', { type: 'button', role: 'menuitem', text: 'Version history' });
  const deleteMenuBtn = h('button', { type: 'button', role: 'menuitem', className: 'deck-library__more-danger', text: 'Delete' });
  const moreMenuList = h('div', { className: 'deck-library__more-menu', role: 'menu' }, [
    testHandMenuBtn, duplicateMenuBtn, versionsMenuBtn, h('hr'), deleteMenuBtn,
  ]);
  const moreSummary = h('summary', { className: 'atlas-ghost', text: '⋯', 'aria-label': 'More actions' });
  const moreMenu = h('details', { className: 'deck-library__more' }, [moreSummary, moreMenuList]);

  const heroActions = h('div', { className: 'deck-library__hero-actions' }, [openButton, copyLinkButton, moreMenu]);
  const heroInfo = h('div', { className: 'deck-library__hero-info' }, [heroTitleRow, editorMeta, breakdownStrip, heroActions]);
  const deckHero = h('div', { className: 'deck-library__hero' }, [coverButton, heroInfo]);

  const conflictCopy = h('p', { text: '' });
  const conflictDiff = h('ul', { className: 'deck-library__conflict-diff' });
  const copyConflictButton = h('button', { type: 'button', className: 'atlas-primary', text: 'Save as new deck' });
  const discardConflictButton = h('button', { type: 'button', className: 'atlas-danger-ghost', text: 'Discard' });
  const conflictCard = h('section', { className: 'deck-library__conflict-card', hidden: '' }, [
    h('strong', { text: 'Sync conflict' }),
    conflictCopy,
    conflictDiff,
    h('div', { className: 'atlas-actions' }, [copyConflictButton, discardConflictButton]),
  ]);

  const descView = h('div', { className: 'deck-library__desc', role: 'button', tabindex: '0', 'aria-label': 'Deck description' });
  const descInput = h('textarea', { className: 'deck-library__desc-input', rows: '3', maxlength: '2000', placeholder: 'Add a description…', 'aria-label': 'Deck description' });
  const descCancelBtn = h('button', { type: 'button', className: 'atlas-ghost', text: 'Cancel' });
  const descSaveBtn = h('button', { type: 'button', className: 'atlas-primary', text: 'Save' });
  const descActions = h('div', { className: 'deck-library__desc-actions' }, [descCancelBtn, descSaveBtn]);
  const descEditor = h('div', { className: 'deck-library__desc-editor', hidden: '' }, [descInput, descActions]);
  const descWrap = h('div', { className: 'deck-library__desc-wrap' }, [descView, descEditor]);

  const analytics = h('div', { className: 'deck-analytics' });
  const cardsPreview = h('div', { className: 'deck-view__sections' });

  editor.append(deckHero, conflictCard, descWrap, analytics, cardsPreview);

  const emptySelection = h('div', { className: 'deck-library__empty-selection' }, [
    h('strong', { text: 'Select a deck' }),
  ]);
  const backToDecks = h('button', { type: 'button', className: 'deck-library__back atlas-ghost', text: '← Decks' });
  const selectedPane = h('section', { className: 'deck-library__selected-pane', 'aria-label': 'Selected deck' }, [
    backToDecks, emptySelection, editor,
  ]);

  const emptyLibrary = h('div', { className: 'atlas-empty-state deck-library__empty-state', hidden: '' }, [
    h('strong', { text: 'No saved decks yet.' }),
    h('div', { className: 'deck-library__empty-actions' }, [
      h('a', { href: '/', className: 'atlas-primary', text: 'Open deckbuilder' }),
    ]),
  ]);

  // Save deck modal (opened from Deckbuilder sidebar)
  const saveSummary = h('div', { className: 'deck-save__summary' });
  const newName = h('input', { maxlength: '80', 'aria-label': 'Deck name' });
  const newDescription = h('textarea', { rows: '2', maxlength: '2000', placeholder: 'Optional', 'aria-label': 'Description' });
  const saveError = h('p', { className: 'atlas-modal-error', role: 'alert', hidden: '' });
  const saveCurrentButton = h('button', { type: 'button', className: 'atlas-primary', text: 'Save' });
  const updateActiveButton = h('button', { type: 'button', className: 'atlas-ghost', text: 'Update current', hidden: '' });
  const cancelSave = h('button', { type: 'button', className: 'atlas-ghost', text: 'Cancel' });
  const closeSaveX = h('button', { type: 'button', className: 'atlas-modal-x', text: '×', 'aria-label': 'Close' });
  const saveDialog = h('dialog', { className: 'atlas-dialog deck-save', 'aria-labelledby': 'deck-save-title' }, [
    h('header', { className: 'atlas-dialog-heading' }, [h('h2', { id: 'deck-save-title', text: 'Save deck' }), closeSaveX]),
    saveSummary,
    h('div', { className: 'deck-save__fields' }, [
      h('label', {}, [h('span', { text: 'Deck name' }), newName]),
      h('label', {}, [h('span', { text: 'Description' }), newDescription]),
    ]),
    saveError,
    h('div', { className: 'atlas-dialog-actions' }, [cancelSave, updateActiveButton, saveCurrentButton]),
  ]);
  document.body.append(saveDialog);

  // Cover picker modal
  const coverGrid = h('div', { className: 'deck-cover__grid' });
  const closeCoverBtn = h('button', { type: 'button', className: 'atlas-ghost', text: 'Cancel' });
  const closeCoverX = h('button', { type: 'button', className: 'atlas-modal-x', text: '×', 'aria-label': 'Close' });
  const coverDialog = h('dialog', { className: 'atlas-dialog deck-cover', 'aria-labelledby': 'deck-cover-title' }, [
    h('header', { className: 'atlas-dialog-heading' }, [h('h2', { id: 'deck-cover-title', text: 'Choose cover' }), closeCoverX]),
    coverGrid,
    h('div', { className: 'atlas-dialog-actions' }, [closeCoverBtn]),
  ]);
  document.body.append(coverDialog);

  // Version history modal
  const versionsStatus = h('p', { className: 'deck-versions__status', text: '' });
  const versionsList = h('ul', { className: 'deck-versions__list' });
  const closeVersionsBtn = h('button', { type: 'button', className: 'atlas-ghost', text: 'Close' });
  const closeVersionsX = h('button', { type: 'button', className: 'atlas-modal-x', text: '×', 'aria-label': 'Close' });
  const versionsDialog = h('dialog', { className: 'atlas-dialog deck-versions', 'aria-labelledby': 'deck-versions-title' }, [
    h('header', { className: 'atlas-dialog-heading' }, [h('h2', { id: 'deck-versions-title', text: 'Version history' }), closeVersionsX]),
    versionsStatus,
    versionsList,
    h('div', { className: 'atlas-dialog-actions' }, [closeVersionsBtn]),
  ]);
  document.body.append(versionsDialog);

  const header = h('header', { className: 'deck-library__header' }, [
    h('div', { className: 'deck-library__title-group' }, [title, subtitle]),
  ]);
  const workspace = h('div', { className: 'deck-library__workspace' }, [listPane, selectedPane]);
  library.append(header, status, emptyLibrary, workspace);

  let localDecks = readLocalDecks(localStorage).decks;
  let cloudDecks = [];
  let pending = [];
  let conflicts = [];
  let selected = null;
  let activeCloudId = null;
  let activeLocalId = null;
  let activeAccountId = null;
  let syncTimer = null;
  let importing = null;
  let currentShareUrl = '';
  let editingName = false;
  let editingDesc = false;
  const previewUploads = new Map();

  function ensureDeckPreview(deck, { force = false } = {}) {
    if (!activeAccountId || !deck?.id || !deck?.revision || typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    if (!force && deck.previewRevision === deck.revision && deck.previewFormat === DECK_PREVIEW_FORMAT) {
      return Promise.resolve(null);
    }
    const mainTotal = totalCards(deck.contents?.main);
    const resTotal = totalCards(deck.contents?.resource);
    if (!mainTotal && !resTotal) {
      return Promise.resolve(null);
    }
    const key = `${deck.id}:${deck.revision}${force ? ':force' : ''}`;
    if (previewUploads.has(key)) return previewUploads.get(key);

    const task = (async () => {
      try {
        const { renderDeckPreviewBlob } = await import('./deck-preview-card.js');
        const payload = await renderDeckPreviewBlob(deck, {
          cardMeta,
          artworkByPath,
          author: getAccount()?.name || null,
        });
        const result = await fetchAccount(`/api/decks/${deck.id}/preview`, {
          method: 'PUT',
          body: payload.blob,
          headers: {
            'Content-Type': payload.contentType,
            'X-Atlas-Deck-Revision': String(deck.revision),
            'X-Atlas-Preview-Format': String(DECK_PREVIEW_FORMAT),
            'X-Atlas-Theme-Color': payload.themeColor,
          },
        });
        const target = cloudDecks.find(item => item.id === deck.id);
        if (target && Number(result?.previewRevision) >= Number(target.previewRevision || 0)) {
          target.previewRevision = result.previewRevision;
          target.previewFormat = result.previewFormat;
          persistAccount();
        }
        return result;
      } catch {
        return null;
      } finally {
        previewUploads.delete(key);
      }
    })();

    previewUploads.set(key, task);
    return task;
  }

  function ensureActivePreview() {
    if (!activeCloudId || !activeAccountId) return null;
    const deck = cloudDecks.find(item => item.id === activeCloudId);
    if (!deck) return null;
    const hasConflict = conflicts.some(c => c.deckId === deck.id);
    const isPending = pending.some(item => item.deckId === deck.id);
    const dirty = JSON.stringify(stableDeckContents(snapshot()))
      !== JSON.stringify(stableDeckContents(deck));
    if (hasConflict || isPending || dirty) return null;
    return ensureDeckPreview(deck);
  }

  function toast(message, tone = 'info') {
    if (!message) return;
    if (notify) notify(message, tone);
    else status.textContent = message;
  }

  function accountId() { const user = getAccount(); return user?.id || user?.discordId || null; }

  function emitActiveDeck(syncOverride = null) {
    if (!onActiveDeckChange) return;
    if (activeCloudId && activeAccountId) {
      const deck = cloudDecks.find(item => item.id === activeCloudId);
      if (!deck) { onActiveDeckChange(null); return; }
      const hasConflict = conflicts.some(c => c.deckId === deck.id);
      const isPending = pending.some(item => item.deckId === deck.id);
      const current = snapshot();
      const dirty = JSON.stringify(stableDeckContents(current))
        !== JSON.stringify(stableDeckContents(deck));
      const syncState = syncOverride || (hasConflict ? 'conflict' : isPending ? 'pending' : dirty ? 'unsaved' : 'synced');
      onActiveDeckChange({ id: deck.id, source: 'account', name: deck.name, syncState });
      return;
    }
    if (activeLocalId) {
      const deck = localDecks.find(item => item.id === activeLocalId);
      if (!deck) { onActiveDeckChange(null); return; }
      const current = snapshot();
      const dirty = JSON.stringify(stableDeckContents(current))
        !== JSON.stringify(stableDeckContents(deck));
      onActiveDeckChange({ id: deck.id, source: 'device', name: deck.name, syncState: syncOverride || (dirty ? 'unsaved' : 'device') });
      return;
    }
    onActiveDeckChange(null);
  }

  function getActiveShareInfo() {
    if (activeCloudId && activeAccountId) {
      const deck = cloudDecks.find(item => item.id === activeCloudId);
      if (!deck) return null;
      const hasConflict = conflicts.some(c => c.deckId === deck.id);
      const isPending = pending.some(item => item.deckId === deck.id);
      const dirty = JSON.stringify(stableDeckContents(snapshot()))
        !== JSON.stringify(stableDeckContents(deck));
      return {
        deck: { ...cloudLocal(deck), source: 'account' },
        synced: Boolean(deck.shareToken) && !hasConflict && !isPending && !dirty,
      };
    }
    if (activeLocalId) {
      const deck = localDecks.find(item => item.id === activeLocalId);
      if (!deck) return null;
      return { deck: { ...deck, source: 'device' }, synced: false };
    }
    return null;
  }

  function persistLocal(message = '') {
    const result = writeLocalDecks(localDecks, localStorage);
    if (!result.ok) status.textContent = 'Could not save locally. Browser storage may be full.';
    else if (message) toast(message, 'success');
    return result.ok;
  }

  function persistAccount(message = '', tone = 'success') {
    if (!activeAccountId) return false;
    const result = writeAccountDeckState(activeAccountId, { decks: cloudDecks, pending, conflicts }, localStorage);
    if (!result.ok) status.textContent = 'Could not cache decks locally.';
    else if (message) toast(message, tone);
    return result.ok;
  }

  function snapshot(deck = getWorkingDeck()) {
    return {
      mode: deck?.mode || 'normal',
      contents: { main: deck?.main || deck?.contents?.main || {}, resource: deck?.resource || deck?.contents?.resource || {} },
      casualPool: deck?.inventory || deck?.casualPool || {},
      packsOpened: deck?.packsOpened || 0,
      catalogSha: deck?.catalogSha || null,
    };
  }

  function cacheAccount() {
    const id = accountId();
    if (id === activeAccountId) return;
    activeCloudId = null;
    activeLocalId = null;
    selected = null;
    editor.hidden = true;
    emptySelection.hidden = false;
    activeAccountId = id;
    cloudDecks = [];
    pending = [];
    conflicts = [];
    if (!id) {
      emitActiveDeck();
      return;
    }
    const cached = readAccountDeckState(id, localStorage);
    if (cached.failed) status.textContent = 'Could not read cached account decks.';
    cloudDecks = cached.decks || [];
    pending = cached.pending || [];
    conflicts = cached.conflicts || [];
    emitActiveDeck();
    importGuestDecks();
  }

  function allItems() {
    return [
      ...(activeAccountId ? [] : localDecks.map(deck => ({ ...deck, source: 'device' }))),
      ...cloudDecks.map(deck => ({ ...cloudLocal(deck), source: 'account' })),
      ...conflicts.map(deck => ({ ...deck, source: 'conflict' })),
    ];
  }

  function currentSelectedValue() {
    if (!selected) return null;
    if (selected.source === 'account') return cloudDecks.find(item => item.id === selected.id) || null;
    if (selected.source === 'device') return localDecks.find(item => item.id === selected.id) || null;
    return selected;
  }

  function cardMeta(path) {
    return cardsByPath?.get(path) || null;
  }

  function cardLabel(path) {
    return cardMeta(path)?.name || fallbackCardName(path);
  }

  function coverUrl(deck) {
    return artworkByPath?.get(deck.cover || Object.keys(deck.contents?.main || {})[0] || Object.keys(deck.contents?.resource || {})[0]);
  }

  function deckOrgans(main) {
    const used = new Set();
    for (const [path, count] of Object.entries(main || {})) {
      if (!count) continue;
      const card = cardMeta(path);
      if (!card) continue;
      if (RESOURCES.includes(card.group)) used.add(card.group);
      for (const r of RESOURCES) {
        if (card.cost?.[r]) used.add(r);
      }
    }
    return RESOURCES.filter(r => used.has(r));
  }

  function getShareUrl(value, source) {
    if (!value || source === 'conflict') return '';
    if (buildShareUrl) return buildShareUrl(value) || '';
    return value.shareToken ? `${location.origin}/share/${value.shareToken}` : '';
  }

  function renderConflictDiff(conflictDeck) {
    conflictDiff.replaceChildren();
    const cloudDeck = cloudDecks.find(d => conflictDeck.id.includes(d.id) || d.name === conflictDeck.name);
    if (!cloudDeck) return;
    for (const [label, section] of [['Main', 'main'], ['Resource', 'resource']]) {
      const localMap = conflictDeck.contents?.[section] || {};
      const cloudMap = cloudDeck.contents?.[section] || {};
      const keys = new Set([...Object.keys(localMap), ...Object.keys(cloudMap)]);
      for (const key of keys) {
        const a = Number(localMap[key] || 0);
        const b = Number(cloudMap[key] || 0);
        if (a !== b) conflictDiff.append(h('li', { text: `${label}: ${cardLabel(key)} (${a} local, ${b} saved)` }));
      }
    }
  }

  function selectDeck(deck, { skipRender = false } = {}) {
    selected = deck;
    emptySelection.hidden = true;
    moreMenu.open = false;
    editingName = false;
    editingDesc = false;
    nameInput.hidden = true;
    editorHeading.hidden = false;
    descEditor.hidden = true;
    resetCopied(copyLinkButton, 'Copy link');

    const value = deck.source === 'account' ? cloudDecks.find(item => item.id === deck.id) : deck;
    if (!value) return;

    const isConflict = deck.source === 'conflict';
    const isCloud = deck.source === 'account';
    const isPending = isCloud && pending.some(item => item.deckId === value.id);

    editorHeading.textContent = value.name || 'Untitled deck';
    editorHeading.classList.toggle('is-editable', !isConflict);
    if (isConflict) {
      editorHeading.removeAttribute('tabindex');
      editorHeading.removeAttribute('title');
      editorHeading.removeAttribute('role');
    } else {
      editorHeading.tabIndex = 0;
      editorHeading.title = 'Click to rename';
      editorHeading.setAttribute('role', 'button');
    }

    const main = value.contents?.main || {};
    const resource = value.contents?.resource || {};
    const mainCount = totalCards(main);
    const resourceCount = totalCards(resource);

    editorMeta.replaceChildren(
      document.createTextNode(`${modeLabel(value.mode) || 'Constructed'} · ${mainCount} main, ${resourceCount} resource`),
    );
    if (isConflict) editorMeta.append(h('span', { className: 'atlas-pill', 'data-tone': 'danger', text: 'Conflict' }));
    else if (isPending) editorMeta.append(h('span', { className: 'atlas-pill', 'data-tone': 'warning', text: 'Sync pending' }));

    const artUrl = coverUrl(value);
    const canChangeCover = !isConflict && Boolean(mainCount || resourceCount);
    coverButton.hidden = !artUrl && !canChangeCover;
    coverButton.disabled = !canChangeCover;
    coverButton.title = canChangeCover ? 'Click to change cover' : '';
    editorArt.hidden = !artUrl;
    coverPlaceholder.hidden = Boolean(artUrl);
    if (artUrl) editorArt.src = artUrl;
    else editorArt.removeAttribute('src');

    breakdownStrip.replaceChildren();
    if (value.mode === 'pack') breakdownStrip.append(h('span', { text: `${value.packsOpened || 0}/6 packs` }));
    breakdownStrip.hidden = !breakdownStrip.childElementCount;
    renderDeckAnalytics(analytics, { main, cardMeta, attachPreview, openCardPreview });

    conflictCard.hidden = !isConflict;
    if (isConflict) {
      conflictCopy.textContent = value.conflictMessage || 'Updated on another device before your local edits synced.';
      renderConflictDiff(value);
    }

    const trimmedDesc = (value.description || '').trim();
    descView.hidden = isConflict && !trimmedDesc;
    descWrap.hidden = isConflict && !trimmedDesc;
    descView.textContent = trimmedDesc || 'Add a description…';
    descView.classList.toggle('is-placeholder', !trimmedDesc);
    descView.classList.toggle('is-editable', !isConflict);
    if (isConflict) {
      descView.removeAttribute('role');
      descView.removeAttribute('tabindex');
      descView.removeAttribute('title');
    } else {
      descView.setAttribute('role', 'button');
      descView.tabIndex = 0;
      descView.title = trimmedDesc ? 'Click to edit description' : 'Add a description';
    }

    currentShareUrl = getShareUrl(value, deck.source);
    copyLinkButton.hidden = !currentShareUrl;

    moreMenu.hidden = isConflict;
    testHandMenuBtn.hidden = !mainCount && !resourceCount;
    versionsMenuBtn.hidden = !isCloud;

    if (isCloud && !isPending && (value.previewRevision !== value.revision || value.previewFormat !== DECK_PREVIEW_FORMAT)) {
      ensureDeckPreview(value);
    }

    renderDeckSections(cardsPreview, {
      analytics: true,
      main,
      resource,
      cardMeta,
      artworkByPath,
      exportDeckSheet: exportDeckSheet
        ? (sectionKey, target) => exportDeckSheet(sectionKey, target.contents)
        : null,
      getExportDeck: () => (selected?.source === 'account' ? cloudDecks.find(item => item.id === selected.id) : selected),
      notify: toast,
      attachPreview,
      openCardPreview,
      sectionHeadingTag: 'h4',
    });
    analytics.querySelector('.analytics-grid').append(cardsPreview.firstElementChild);
    editor.hidden = false;
    if (!skipRender) render();
  }

  function startNameEdit() {
    if (!selected || selected.source === 'conflict' || editingName) return;
    editingName = true;
    nameInput.value = currentSelectedValue()?.name || editorHeading.textContent || '';
    editorHeading.hidden = true;
    nameInput.hidden = false;
    nameInput.focus();
    nameInput.select();
  }

  async function commitNameEdit() {
    if (!editingName) return;
    editingName = false;
    const nextName = nameInput.value.trim();
    const currentName = currentSelectedValue()?.name || '';
    nameInput.hidden = true;
    editorHeading.hidden = false;
    if (!nextName || nextName === currentName) return;
    await patchSelectedFields({ name: nextName });
  }

  function cancelNameEdit() {
    if (!editingName) return;
    editingName = false;
    nameInput.hidden = true;
    editorHeading.hidden = false;
  }

  function startDescEdit() {
    if (!selected || selected.source === 'conflict' || editingDesc) return;
    editingDesc = true;
    descInput.value = currentSelectedValue()?.description || '';
    descView.hidden = true;
    descEditor.hidden = false;
    descInput.focus();
  }

  async function commitDescEdit() {
    if (!editingDesc) return;
    editingDesc = false;
    const nextDesc = descInput.value.trim();
    const currentDesc = (currentSelectedValue()?.description || '').trim();
    descEditor.hidden = true;
    descView.hidden = false;
    if (nextDesc === currentDesc) return;
    await patchSelectedFields({ description: nextDesc });
  }

  function cancelDescEdit() {
    if (!editingDesc) return;
    editingDesc = false;
    descEditor.hidden = true;
    descView.hidden = false;
  }

  async function patchSelectedFields(partial) {
    if (!selected || selected.source === 'conflict') return false;
    const isCloud = selected.source === 'account';
    const deck = isCloud ? cloudDecks.find(value => value.id === selected.id) : localDecks.find(value => value.id === selected.id);
    if (!deck) return false;
    const nextFields = {
      name: partial.name !== undefined ? (partial.name.trim() || 'Untitled deck') : deck.name,
      description: partial.description !== undefined ? partial.description : (deck.description || ''),
      cover: partial.cover !== undefined ? (partial.cover || null) : (deck.cover || null),
    };
    if (
      nextFields.name === (deck.name || '')
      && nextFields.description === (deck.description || '')
      && nextFields.cover === (deck.cover || null)
    ) {
      return true;
    }
    if (!isCloud) {
      deck.name = nextFields.name;
      deck.description = nextFields.description;
      deck.cover = nextFields.cover;
      deck.updatedAt = new Date().toISOString();
      persistLocal('Deck updated.');
      selected = { ...deck, source: 'device' };
      selectDeck(selected);
      emitActiveDeck();
      return true;
    }
    const body = { ...nextFields, expectedRevision: deck.revision, operationKey: makeOperationKey('deck') };
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}`, { method: 'PATCH', body });
      Object.assign(deck, response.deck || response);
      persistAccount('Deck updated.');
      ensureDeckPreview(deck);
      selected = { ...cloudLocal(deck), source: 'account' };
      selectDeck(selected);
      emitActiveDeck();
      return true;
    } catch (error) {
      if (retryLater(error)) {
        pending.push({ key: body.operationKey, kind: 'patch', deckId: deck.id, body, localDeck: { ...cloudLocal(deck), ...nextFields } });
        persistAccount('Saved locally. Sync pending.', 'info');
        selectDeck({ ...cloudLocal(deck), source: 'account' });
        emitActiveDeck();
        return true;
      }
      toast(error.message || 'Could not update deck.', 'warning');
      selectDeck({ ...cloudLocal(deck), source: 'account' });
      return false;
    }
  }

  function openCoverDialog() {
    if (!selected || selected.source === 'conflict') return;
    const value = currentSelectedValue();
    if (!value) return;
    const main = value.contents?.main || {};
    const resource = value.contents?.resource || {};
    const paths = [...new Set([...Object.keys(main), ...Object.keys(resource)])]
      .sort((a, b) => cardLabel(a).localeCompare(cardLabel(b)));
    coverGrid.replaceChildren();

    const autoBtn = h('button', {
      type: 'button',
      className: `deck-cover__option deck-cover__option--auto${!value.cover ? ' is-selected' : ''}`,
      onClick: () => { coverDialog.close(); patchSelectedFields({ cover: null }); },
    }, [
      h('span', { className: 'deck-cover__auto-label', text: 'Auto (first card)' }),
    ]);
    coverGrid.append(autoBtn);

    for (const path of paths) {
      const label = cardLabel(path);
      const src = artworkByPath?.get(path) || cardMeta(path)?.url;
      const option = h('button', {
        type: 'button',
        className: `deck-cover__option${value.cover === path ? ' is-selected' : ''}`,
        onClick: () => { coverDialog.close(); patchSelectedFields({ cover: path }); },
      });
      if (src) option.append(h('img', { src, alt: '', loading: 'lazy' }));
      option.append(h('span', { text: label }));
      coverGrid.append(option);
    }

    coverDialog.showModal();
  }

  async function openVersionsDialog() {
    if (!selected || selected.source !== 'account') return;
    const deck = cloudDecks.find(item => item.id === selected.id);
    if (!deck) return;
    versionsStatus.textContent = 'Loading…';
    versionsList.replaceChildren();
    versionsDialog.showModal();
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}/versions`);
      if (!versionsDialog.open || selected?.id !== deck.id || selected?.source !== 'account') return;
      const list = response.versions || [];
      if (!list.length) {
        versionsStatus.textContent = 'No saved versions.';
        return;
      }
      versionsStatus.textContent = '';
      for (const version of list) {
        const mainCount = totalCards(version.contents?.main);
        const resCount = totalCards(version.contents?.resource);
        const dateText = version.createdAt
          ? new Date(Number(version.createdAt) * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
          : '';
        const isCurrent = version.revision === deck.revision;
        const metaText = [dateText, `${mainCount}/${resCount}`].filter(Boolean).join(' · ');
        const action = isCurrent
          ? h('span', { className: 'atlas-pill', 'data-tone': 'accent', text: 'Current' })
          : h('button', {
            type: 'button',
            className: 'atlas-ghost',
            text: 'Restore',
            onClick: () => restoreVersion(deck, version.revision),
          });
        versionsList.append(h('li', { className: 'deck-versions__row' }, [
          h('div', { className: 'deck-versions__info' }, [
            h('strong', { text: `Version ${version.revision}` }),
            h('span', { className: 'deck-versions__meta', text: metaText }),
          ]),
          action,
        ]));
      }
    } catch {
      if (versionsDialog.open) versionsStatus.textContent = 'Could not load version history.';
    }
  }

  async function openSelected() {
    if (!selected) return;
    const { id, source } = selected;
    const value = source === 'account' ? cloudDecks.find(item => item.id === id) : selected;
    if (!value) { toast('This deck is no longer available.', 'warning'); return; }
    if (!await preserveWorking(value)) return;
    const contents = value.contents || { main: {}, resource: {} };
    const current = getWorkingDeck();
    const poolMissing = value.mode === 'pack' && !Object.keys(value.casualPool || {}).length;
    const keepCurrentPool = poolMissing && current?.mode === 'pack' && Object.keys(current.inventory || current.casualPool || {}).length;
    activeCloudId = source === 'account' ? id : null;
    activeLocalId = source === 'device' ? id : null;
    const pool = keepCurrentPool ? (current.inventory || current.casualPool) : (value.casualPool || {});
    applyWorkingDeck({
      mode: value.mode, main: copy(contents.main || {}), resource: copy(contents.resource || {}),
      inventory: copy(pool), casualPool: copy(pool), packsOpened: keepCurrentPool ? current.packsOpened || 0 : value.packsOpened || 0,
      catalogSha: value.catalogSha,
    });
    emitActiveDeck();
    const message = keepCurrentPool
      ? `Opened ${value.name} (kept current pack pool).`
      : poolMissing ? `Opened ${value.name} (no saved pack pool).` : `Opened ${value.name}.`;
    if (onOpen) onOpen(message);
    else toast(message, 'success');
  }

  // Resolves false when the user keeps their current builder deck instead.
  async function preserveWorking(nextDeck) {
    const current = getWorkingDeck();
    if (!hasCards(current)) return true;
    const value = snapshot(current);
    const stable = stableDeckContents(value);
    if (JSON.stringify(stable) === JSON.stringify(stableDeckContents(nextDeck))) return true;
    if (!Object.keys(stable.contents.main).length && !Object.keys(stable.contents.resource).length && !Object.keys(stable.casualPool).length) return true;
    if (activeAccountId) {
      if (activeCloudId && cloudDecks.some(deck => deck.id === activeCloudId)) return true;
      return confirmDialog({
        title: 'Replace unsaved deck?',
        message: 'Your current builder deck has unsaved changes.',
        confirmLabel: 'Replace',
        danger: true,
      });
    }
    localDecks.unshift(createLocalDeck({ ...value, name: `Working copy · ${new Date().toLocaleString()}` }));
    persistLocal('Previous deck saved.');
    return true;
  }

  function render({ previewFirst = false } = {}) {
    const items = allItems();
    const distinctModes = new Set(items.map(deck => deck.mode)).size;

    searchRow.hidden = items.length <= 1;
    modePills.hidden = distinctModes <= 1 && activeModeFilter === 'all';
    filters.hidden = searchRow.hidden && modePills.hidden;

    subtitle.textContent = items.length ? `${items.length} ${items.length === 1 ? 'deck' : 'decks'}` : '';
    emptyLibrary.hidden = Boolean(items.length);
    workspace.hidden = !items.length;
    if (!items.length) return;

    const query = search.value.trim().toLocaleLowerCase();
    const values = items.filter(deck => {
      if (activeModeFilter !== 'all' && deck.mode !== activeModeFilter) return false;
      return `${deck.name} ${deck.description || ''}`.toLocaleLowerCase().includes(query);
    });
    values.sort(sort.value === 'name'
      ? (a, b) => a.name.localeCompare(b.name)
      : (a, b) => updatedMs(b.updatedAt) - updatedMs(a.updatedAt));

    if (previewFirst && !selected && values.length) {
      selectDeck(values[0]);
      return;
    }

    rows.replaceChildren();
    if (!values.length) {
      rows.append(h('p', {
        className: 'deck-library__no-results',
        text: 'No decks match your filters.',
      }));
      return;
    }

    for (const deck of values) {
      const isSelected = selected?.id === deck.id && selected?.source === deck.source;
      const row = h('button', { type: 'button', className: `deck-library__row${isSelected ? ' is-selected' : ''}` });
      const src = coverUrl(deck);
      if (src) {
        row.append(h('img', { className: 'deck-library__row-thumb', src, alt: '', loading: 'lazy' }));
      } else {
        row.append(h('span', { className: 'deck-library__row-thumb deck-library__row-thumb--empty', 'aria-hidden': 'true' }));
      }

      const mainTotal = totalCards(deck.contents?.main);
      const resourceTotal = totalCards(deck.contents?.resource);
      const isPending = deck.source === 'account' && pending.some(item => item.deckId === deck.id);

      const topRow = h('span', { className: 'deck-library__row-top' }, [
        h('span', { className: 'deck-library__row-title', text: deck.name || 'Untitled deck' }),
      ]);

      const metaRow = h('span', { className: 'deck-library__row-meta-row' });
      const organs = deckOrgans(deck.contents?.main);
      if (organs.length) {
        metaRow.append(h('span', { className: 'deck-library__row-organs', 'aria-hidden': 'true' },
          organs.map(r => h('img', { src: `/tokens/${r.toLowerCase()}.png`, alt: '' }))));
      }
      metaRow.append(h('span', { className: 'deck-library__row-meta', text: `${modeLabel(deck.mode) || 'Constructed'} · ${mainTotal}/${resourceTotal}` }));

      if (deck.source === 'conflict') metaRow.append(h('span', { className: 'atlas-pill', 'data-tone': 'danger', text: 'Conflict' }));
      else if (isPending) metaRow.append(h('span', { className: 'atlas-pill', 'data-tone': 'warning', text: 'Sync pending' }));

      row.append(h('span', { className: 'deck-library__row-copy' }, [topRow, metaRow]));
      row.addEventListener('click', () => {
        selectDeck(deck);
        library.classList.add('is-showing-deck');
        openButton.focus();
      });
      rows.append(row);
    }
  }

  async function loadCloud() {
    cacheAccount();
    if (!activeAccountId) return;
    await importing;
    try {
      const requestedAccount = activeAccountId;
      let after = null;
      const loaded = [];
      do {
        const query = new URLSearchParams();
        if (after) query.set('after', after);
        const qs = query.toString();
        const response = await fetchAccount(`/api/decks${qs ? `?${qs}` : ''}`);
        loaded.push(...(response.decks || []));
        after = response.after || null;
      } while (after);
      if (requestedAccount !== activeAccountId) return;
      cloudDecks = loaded;
      persistAccount();
      await flushPending();
      if (!pending.length && !conflicts.length) status.textContent = '';
      if (selected?.source === 'account') {
        const refreshed = cloudDecks.find(item => item.id === selected.id);
        if (refreshed) selectDeck({ ...cloudLocal(refreshed), source: 'account' }, { skipRender: true });
        else {
          selected = null;
          editor.hidden = true;
          emptySelection.hidden = false;
          library.classList.remove('is-showing-deck');
        }
      }
    } catch {
      status.textContent = 'Offline. Showing saved copy.';
    }
    emitActiveDeck();
    render();
  }

  async function flushPending() {
    for (const item of [...pending]) {
      try {
        let result;
        if (item.kind === 'create') result = await fetchAccount('/api/decks', { method: 'POST', body: item.body });
        else result = await fetchAccount(`/api/decks/${item.deckId}`, { method: 'PATCH', body: item.body });
        const deck = result.deck || result;
        cloudDecks = [deck, ...cloudDecks.filter(value => value.id !== deck.id)];
        pending = pending.filter(value => value.key !== item.key);
        for (const newer of pending.filter(value => value.kind === 'patch' && value.deckId === deck.id)) {
          newer.body.expectedRevision = deck.revision;
        }
        ensureDeckPreview(deck);
      } catch (error) {
        if (/changed elsewhere|revision|conflict/i.test(error.message || '')) {
          if (error.data?.current) cloudDecks = [error.data.current, ...cloudDecks.filter(deck => deck.id !== error.data.current.id)];
          const latest = [...pending].reverse().find(value => value.kind === 'patch' && value.deckId === item.deckId) || item;
          conflicts.push({ ...latest.localDeck, id: `conflict-${latest.key}`, deckId: item.deckId, source: 'conflict', pendingKey: latest.key, conflictMessage: error.message });
          pending = pending.filter(value => !(value.kind === 'patch' && value.deckId === item.deckId));
        }
        break;
      }
    }
    persistAccount();
    emitActiveDeck();
  }

  async function deleteSelected() {
    if (!selected) return;
    const isConflict = selected.source === 'conflict';
    const ok = await confirmDialog({
      title: isConflict ? 'Discard conflict?' : 'Delete deck',
      message: isConflict ? `Discard local changes for "${selected.name}"?` : `Delete "${selected.name}"?`,
      warning: isConflict ? '' : selected.source === 'account' ? 'This deletes the deck and its version history.' : "This can't be undone.",
      confirmLabel: isConflict ? 'Discard' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    if (selected.source === 'account') {
      try {
        await fetchAccount(`/api/decks/${selected.id}`, { method: 'DELETE' });
        cloudDecks = cloudDecks.filter(deck => deck.id !== selected.id);
        if (activeCloudId === selected.id) activeCloudId = null;
        persistAccount('Deck deleted.');
      } catch (error) {
        toast(error.message || 'Could not delete deck.', 'warning');
        return;
      }
    } else if (selected.source === 'conflict') {
      conflicts = conflicts.filter(deck => deck.id !== selected.id);
      persistAccount('Conflict discarded.', 'info');
    } else {
      localDecks = localDecks.filter(deck => deck.id !== selected.id);
      if (activeLocalId === selected.id) activeLocalId = null;
      persistLocal('Deck deleted.');
    }
    selected = null;
    editor.hidden = true;
    emptySelection.hidden = false;
    library.classList.remove('is-showing-deck');
    emitActiveDeck();
    render();
  }

  async function saveConflictCopy() {
    if (!selected || selected.source !== 'conflict') return;
    const local = selected;
    const body = {
      mode: local.mode, name: `${local.name} (copy)`.slice(0, 80), description: local.description || '', contents: local.contents,
      casualPool: local.casualPool, packsOpened: local.packsOpened || 0, catalogSha: local.catalogSha, operationKey: makeOperationKey('deck'),
      importKey: importKey(activeAccountId, local.id),
    };
    try {
      const response = await fetchAccount('/api/decks', { method: 'POST', body });
      const created = response.deck || response;
      cloudDecks = [created, ...cloudDecks.filter(deck => deck.id !== created.id)];
      conflicts = conflicts.filter(deck => deck.id !== local.id);
      persistAccount('Saved as a new deck.');
      ensureDeckPreview(created);
      selectDeck({ ...cloudLocal(created), source: 'account' });
    } catch (error) {
      toast(error.message || 'Could not save conflict copy.', 'warning');
    }
  }

  async function restoreVersion(deck, revision) {
    if (!deck || !Number.isSafeInteger(revision) || revision < 1) return;
    const ok = await confirmDialog({
      title: 'Restore version',
      message: `Restore "${deck.name}" to version ${revision}?`,
      details: 'Saves a new version while keeping earlier ones.',
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    const body = { revision, expectedRevision: deck.revision, operationKey: makeOperationKey('deck') };
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}/restore`, { method: 'POST', body });
      Object.assign(deck, response.deck || response);
      versionsDialog.close();
      persistAccount(`Restored version ${revision}.`);
      ensureDeckPreview(deck);
      if (activeCloudId === deck.id) {
        await preserveWorking(deck);
        applyWorkingDeck({
          mode: deck.mode, main: copy(deck.contents.main || {}), resource: copy(deck.contents.resource || {}),
          inventory: copy(deck.casualPool || {}), casualPool: copy(deck.casualPool || {}), packsOpened: deck.packsOpened || 0, catalogSha: deck.catalogSha,
        });
      }
      selectDeck({ ...cloudLocal(deck), source: 'account' });
      emitActiveDeck();
    } catch (error) {
      versionsStatus.textContent = error.message || 'Could not restore version.';
    }
  }

  // Guest decks move to the account the first time someone signs in on this
  // device. The import key makes retries return the deck created earlier.
  function importGuestDecks() {
    const owner = activeAccountId;
    const decks = [...localDecks];
    if (!owner || !decks.length || importing) return importing;
    importing = (async () => {
      const moved = new Set();
      for (const deck of decks) {
        const key = importKey(owner, deck.id);
        try {
          const response = await fetchAccount('/api/decks', { method: 'POST', body: { ...deckBody(deck), operationKey: makeOperationKey('deck'), importKey: key } });
          if (activeAccountId !== owner) return;
          const created = response.deck || response;
          cloudDecks = [created, ...cloudDecks.filter(item => item.id !== created.id)];
          moved.add(deck.id);
        } catch (error) {
          if (activeAccountId !== owner || retryLater(error)) break;
        }
      }
      if (!moved.size || activeAccountId !== owner) return;
      localDecks = localDecks.filter(deck => !moved.has(deck.id));
      persistLocal('');
      persistAccount();
      toast(`Synced ${moved.size} local ${moved.size === 1 ? 'deck' : 'decks'} to your account.`, 'success');
      emitActiveDeck();
      render();
    })().finally(() => { importing = null; });
    return importing;
  }

  async function updateActiveSaved() {
    cacheAccount();
    const working = getWorkingDeck();
    if (!hasCards(working)) {
      saveError.textContent = 'Add cards before saving.';
      saveError.hidden = false;
      return false;
    }
    const value = snapshot(working);
    const nextName = newName.value.trim();
    const nextDescription = newDescription.value.trim();

    if (activeCloudId && activeAccountId) {
      const deck = cloudDecks.find(item => item.id === activeCloudId);
      if (deck && deck.mode === value.mode) {
        const body = { ...value, name: nextName || deck.name, description: nextDescription, expectedRevision: deck.revision, operationKey: makeOperationKey('deck') };
        try {
          const response = await fetchAccount(`/api/decks/${deck.id}`, { method: 'PATCH', body });
          Object.assign(deck, response.deck || response);
          persistAccount('Deck updated.');
          ensureDeckPreview(deck);
          emitActiveDeck('synced');
          if (library.isConnected) selectDeck({ ...cloudLocal(deck), source: 'account' });
          return true;
        } catch (error) {
          if (retryLater(error)) {
            pending.push({ key: body.operationKey, kind: 'patch', deckId: deck.id, body, localDeck: { ...cloudLocal(deck), ...value, name: body.name, description: nextDescription } });
            persistAccount('Saved locally. Sync pending.', 'info');
            emitActiveDeck('pending');
            render();
            return true;
          }
          saveError.textContent = error.message || 'Could not update deck.';
          saveError.hidden = false;
          return false;
        }
      }
    }

    if (activeLocalId) {
      const deck = localDecks.find(item => item.id === activeLocalId);
      if (deck && deck.mode === value.mode) {
        deck.name = nextName || deck.name;
        deck.description = nextDescription;
        deck.contents = value.contents;
        deck.casualPool = value.casualPool;
        deck.packsOpened = value.packsOpened;
        deck.catalogSha = value.catalogSha;
        deck.updatedAt = new Date().toISOString();
        if (!persistLocal('Deck updated.')) return false;
        emitActiveDeck('device');
        if (library.isConnected) selectDeck({ ...deck, source: 'device' });
        return true;
      }
    }
    return false;
  }

  async function saveCurrent() {
    cacheAccount();
    const working = getWorkingDeck();
    if (!hasCards(working)) {
      saveError.textContent = 'Add cards before saving.';
      saveError.hidden = false;
      return false;
    }
    const deck = createLocalDeck({
      ...snapshot(working),
      name: newName.value.trim() || 'Untitled deck',
      description: newDescription.value.trim(),
    });
    if (!activeAccountId) {
      localDecks.unshift(deck);
      if (!persistLocal('Deck saved.')) {
        localDecks.shift();
        return false;
      }
      activeCloudId = null;
      activeLocalId = deck.id;
      newName.value = '';
      newDescription.value = '';
      emitActiveDeck('device');
      if (library.isConnected) selectDeck({ ...deck, source: 'device' });
      else render();
      return true;
    }
    const body = { ...deckBody(deck), operationKey: makeOperationKey('deck') };
    try {
      const response = await fetchAccount('/api/decks', { method: 'POST', body });
      const created = response.deck || response;
      cloudDecks.unshift(created);
      activeCloudId = created.id;
      activeLocalId = null;
      newName.value = '';
      newDescription.value = '';
      persistAccount('Deck saved.');
      ensureDeckPreview(created);
      emitActiveDeck('synced');
      if (library.isConnected) selectDeck({ ...cloudLocal(created), source: 'account' });
      else render();
      return true;
    } catch (error) {
      if (retryLater(error)) {
        pending.push({ key: body.operationKey, kind: 'create', body, localDeck: deck });
        newName.value = '';
        newDescription.value = '';
        persistAccount('Saved locally. Sync pending.', 'info');
        emitActiveDeck('pending');
        render();
        return true;
      }
      saveError.textContent = error.message || 'Could not save deck.';
      saveError.hidden = false;
      return false;
    }
  }

  async function duplicateSelected() {
    if (!selected || selected.source === 'conflict') return;
    const deck = selected.source === 'account' ? cloudDecks.find(value => value.id === selected.id) : selected;
    if (!deck) return;
    const name = `${deck.name} copy`.slice(0, 80);
    if (selected.source !== 'account') {
      const { id, cloudId, revision, ...data } = deck;
      const copyDeck = createLocalDeck({ ...data, name });
      localDecks.unshift(copyDeck);
      persistLocal('Deck duplicated.');
      selectDeck({ ...copyDeck, source: 'device' });
      return;
    }
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}/copy`, { method: 'POST', body: { name, operationKey: makeOperationKey('deck') } });
      const created = response.deck || response;
      cloudDecks.unshift(created);
      persistAccount('Deck duplicated.');
      ensureDeckPreview(created);
      selectDeck({ ...cloudLocal(created), source: 'account' });
    } catch (error) {
      toast(error.message || 'Could not duplicate deck.', 'warning');
    }
  }

  async function prepareSignout() {
    await flushPending();
    if (!pending.length && !conflicts.length) return true;
    status.textContent = 'Sync pending changes and resolve conflicts before signing out.';
    if (!library.isConnected) {
      location.assign('/decks?sync=pending');
    } else {
      status.scrollIntoView({ block: 'nearest' });
      render();
    }
    return false;
  }

  function trackWorkingDeck(state = getWorkingDeck()) {
    const value = snapshot(state);
    if (activeLocalId) {
      const local = localDecks.find(item => item.id === activeLocalId);
      if (local && local.mode !== value.mode) activeLocalId = null;
      emitActiveDeck();
    }
    if (!activeCloudId || !activeAccountId) return false;
    const deck = cloudDecks.find(value => value.id === activeCloudId);
    if (!deck) return false;
    if (value.mode !== deck.mode) {
      activeCloudId = null;
      emitActiveDeck();
      return false;
    }
    const current = stableDeckContents(value);
    const saved = stableDeckContents(deck);
    if (JSON.stringify(current) === JSON.stringify(saved)) {
      emitActiveDeck();
      return false;
    }
    const body = { ...value, expectedRevision: deck.revision, operationKey: makeOperationKey('deck') };
    pending = pending.filter(item => !(item.kind === 'patch' && item.deckId === deck.id));
    pending.push({ key: body.operationKey, kind: 'patch', deckId: deck.id, body, localDeck: { ...cloudLocal(deck), ...value } });
    persistAccount();
    emitActiveDeck('saving');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { flushPending().then(() => { emitActiveDeck(); render(); }); }, 700);
    return true;
  }

  function detachActiveDeck() {
    activeCloudId = null;
    activeLocalId = null;
    emitActiveDeck();
  }

  // Copies a shared or event deck into My Decks: the account when signed in,
  // otherwise this device.
  async function copyToLibrary(input) {
    cacheAccount();
    const deck = createLocalDeck({ ...input, id: undefined });
    if (!activeAccountId) {
      localDecks.unshift(deck);
      if (!persistLocal('')) {
        localDecks.shift();
        throw new Error('Could not save on this device. Browser storage may be full.');
      }
      render();
      return;
    }
    const response = await fetchAccount('/api/decks', { method: 'POST', body: { ...deckBody(deck), operationKey: makeOperationKey('deck') } });
    const created = response.deck || response;
    cloudDecks = [created, ...cloudDecks.filter(item => item.id !== created.id)];
    persistAccount();
    ensureDeckPreview(created);
    render();
  }

  function getSavedDecks() {
    if (activeAccountId) return cloudDecks.map(deck => ({ ...cloudLocal(deck), source: 'account' }));
    return localDecks.map(deck => ({ ...deck, source: 'device' }));
  }

  openButton.addEventListener('click', openSelected);
  copyLinkButton.addEventListener('click', async () => {
    if (!currentShareUrl || copyLinkButton.disabled) return;
    const source = selected?.source;
    const value = currentSelectedValue();
    if (!value || source === 'conflict') return;

    copyLinkButton.disabled = true;
    let targetUrl = currentShareUrl;
    let copied = false;
    try {
      if (source === 'account') {
        if ((value.previewRevision !== value.revision || value.previewFormat !== DECK_PREVIEW_FORMAT)) {
          copied = await copyText(targetUrl).catch(() => false);
          copyLinkButton.textContent = 'Preparing…';
          await ensureDeckPreview(value);
        }
      } else if (source === 'device') {
        copyLinkButton.textContent = 'Preparing…';
        const { uploadStatelessSharePreview } = await import('./deck-preview-card.js');
        const uploaded = await uploadStatelessSharePreview(value, {
          cardMeta,
          artworkByPath,
          author: null,
        });
        if (buildShareUrl) {
          targetUrl = buildShareUrl(value, { previewId: uploaded?.id || null }) || targetUrl;
        }
      }
      copied = (await copyText(targetUrl).catch(() => false)) || copied;
      if (copied) {
        flashCopied(copyLinkButton, 'Copy link', { label: 'Copied', duration: 1500 });
        toast('Link copied.', 'success');
      } else {
        copyLinkButton.textContent = 'Copy link';
        toast('Could not copy link.', 'warning');
      }
    } finally {
      copyLinkButton.disabled = false;
      if (copyLinkButton.textContent === 'Preparing…') copyLinkButton.textContent = 'Copy link';
    }
  });

  editorHeading.addEventListener('click', startNameEdit);
  editorHeading.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      startNameEdit();
    }
  });
  nameInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitNameEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelNameEdit();
      editorHeading.focus();
    }
  });
  nameInput.addEventListener('blur', commitNameEdit);

  descView.addEventListener('click', startDescEdit);
  descView.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      startDescEdit();
    }
  });
  descCancelBtn.addEventListener('mousedown', event => event.preventDefault());
  descSaveBtn.addEventListener('mousedown', event => event.preventDefault());
  descCancelBtn.addEventListener('click', () => { cancelDescEdit(); descView.focus(); });
  descSaveBtn.addEventListener('click', commitDescEdit);
  descInput.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      commitDescEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelDescEdit();
      descView.focus();
    }
  });
  descEditor.addEventListener('focusout', () => {
    setTimeout(() => {
      if (editingDesc && !descEditor.contains(document.activeElement)) commitDescEdit();
    }, 0);
  });

  coverButton.addEventListener('click', () => { moreMenu.open = false; openCoverDialog(); });
  testHandMenuBtn.addEventListener('click', () => {
    moreMenu.open = false;
    const value = currentSelectedValue();
    if (!value) return;
    openHandTester({
      backs,
      main: value.contents?.main || {},
      resource: value.contents?.resource || {},
      cardMeta,
      attachPreview,
    });
  });
  duplicateMenuBtn.addEventListener('click', () => { moreMenu.open = false; duplicateSelected(); });
  versionsMenuBtn.addEventListener('click', () => { moreMenu.open = false; openVersionsDialog(); });
  deleteMenuBtn.addEventListener('click', () => { moreMenu.open = false; deleteSelected(); });

  copyConflictButton.addEventListener('click', saveConflictCopy);
  discardConflictButton.addEventListener('click', deleteSelected);

  document.addEventListener('click', event => {
    if (moreMenu.open && !moreMenu.contains(event.target)) moreMenu.open = false;
  });
  moreMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && moreMenu.open) {
      moreMenu.open = false;
      moreSummary.focus();
    }
  });

  function showSave() {
    cacheAccount();
    saveError.hidden = true;
    saveError.textContent = '';
    const working = getWorkingDeck();
    const mainCount = totalCards(working?.main);
    const resourceCount = totalCards(working?.resource);
    saveSummary.textContent = `${modeLabel(working?.mode) || 'Constructed'} · ${mainCount} main, ${resourceCount} resource`;

    const activeDeck = activeCloudId
      ? cloudDecks.find(d => d.id === activeCloudId)
      : activeLocalId
        ? localDecks.find(d => d.id === activeLocalId)
        : null;
    if (activeDeck && activeDeck.mode === (working?.mode || 'normal')) {
      newName.value = activeDeck.name || '';
      newDescription.value = activeDeck.description || '';
      updateActiveButton.textContent = `Update "${activeDeck.name}"`;
      updateActiveButton.hidden = false;
    } else {
      newName.value = '';
      newDescription.value = '';
      updateActiveButton.hidden = true;
    }

    saveDialog.showModal();
    newName.focus();
  }

  cancelSave.addEventListener('click', () => saveDialog.close());
  closeSaveX.addEventListener('click', () => saveDialog.close());
  saveDialog.addEventListener('click', event => { if (event.target === saveDialog) saveDialog.close(); });

  closeCoverBtn.addEventListener('click', () => coverDialog.close());
  closeCoverX.addEventListener('click', () => coverDialog.close());
  coverDialog.addEventListener('click', event => { if (event.target === coverDialog) coverDialog.close(); });

  closeVersionsBtn.addEventListener('click', () => versionsDialog.close());
  closeVersionsX.addEventListener('click', () => versionsDialog.close());
  versionsDialog.addEventListener('click', event => { if (event.target === versionsDialog) versionsDialog.close(); });

  backToDecks.addEventListener('click', () => {
    library.classList.remove('is-showing-deck');
    rows.querySelector('.is-selected')?.focus();
  });
  newName.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); saveCurrentButton.click(); }
  });
  updateActiveButton.addEventListener('click', async () => {
    updateActiveButton.disabled = true;
    saveError.hidden = true;
    saveError.textContent = '';
    try {
      if (await updateActiveSaved()) saveDialog.close();
    } finally { updateActiveButton.disabled = false; }
  });
  saveCurrentButton.addEventListener('click', async () => {
    saveCurrentButton.disabled = true;
    saveError.hidden = true;
    saveError.textContent = '';
    try {
      if (await saveCurrent()) saveDialog.close();
    } finally { saveCurrentButton.disabled = false; }
  });

  search.addEventListener('input', render);
  sort.addEventListener('change', render);

  async function showPage(page) {
    cacheAccount();
    status.textContent = '';
    library.classList.remove('is-showing-deck');
    page.append(library);
    if (new URLSearchParams(location.search).get('sync') === 'pending') {
      status.textContent = 'Sync pending changes and resolve conflicts before signing out.';
      history.replaceState(null, '', '/decks');
    }
    render();
    await loadCloud();
    render({ previewFirst: matchMedia('(min-width: 761px)').matches });
  }

  document.addEventListener('atlas-account-change', () => { cacheAccount(); render(); });
  cacheAccount();
  render();
  return {
    showSave,
    showPage,
    refresh: loadCloud,
    trackWorkingDeck,
    syncPending: flushPending,
    prepareSignout,
    saveCurrent,
    copyToLibrary,
    detachActiveDeck,
    getSavedDecks,
    getActiveShareInfo,
    ensureActivePreview,
    preserveWorking,
    clearAccountCache: id => clearAccountDeckCache(id, localStorage),
    get decks() { return localDecks; },
  };
}
