import { accountRequest, atlasAccount } from './account-menu.js';
import { clearAccountDeckCache, createLocalDeck, importKey, readAccountDeckState, readLocalDecks, safeLocalStorage, selectedImportPreview, snapshotImportId, stableDeckContents, writeAccountDeckState, writeLocalDecks } from './local-decks.js';

const h = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') node.textContent = value;
    else if (key === 'className') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, String(value));
  }
  for (const child of children) node.append(child);
  return node;
};

const MODE_NAMES = { normal: 'Constructed', pack: 'Limited', anarchy: 'Anarchy' };
const operationKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
const copy = value => JSON.parse(JSON.stringify(value));
const hasCards = deck => Object.keys(deck?.main || {}).length || Object.keys(deck?.resource || {}).length || Object.keys(deck?.inventory || {}).length;
const cloudLocal = deck => ({ ...deck, cloudId: deck.id, mode: deck.mode, contents: deck.contents || { main: {}, resource: {} },
  casualPool: deck.casualPool || {}, packsOpened: deck.packsOpened || 0, notes: deck.notes || '', updatedAt: String(deck.updatedAt || '') });

/** Mount the deck library. trackWorkingDeck should be called after builder edits. */
export function mountDeckLibrary({ getWorkingDeck, getGuestWorkingDeck = getWorkingDeck, applyWorkingDeck, button = '#my-decks-toggle', storage, fetchAccount = accountRequest, getAccount = atlasAccount } = {}) {
  const trigger = typeof button === 'string' ? document.querySelector(button) : button;
  if (!trigger || typeof getWorkingDeck !== 'function' || typeof applyWorkingDeck !== 'function') return null;
  const localStorage = storage === undefined ? safeLocalStorage() : storage;
  const dialog = h('dialog', { className: 'atlas-dialog deck-library', 'aria-labelledby': 'deck-library-title' });
  const form = h('form', { method: 'dialog', className: 'deck-library__form' });
  const title = h('h2', { id: 'deck-library-title', text: 'My Decks' });
  const status = h('p', { className: 'deck-library__status', role: 'status', 'aria-live': 'polite' });
  const search = h('input', { type: 'search', placeholder: 'Search decks', 'aria-label': 'Search decks' });
  const sort = h('select', { 'aria-label': 'Sort decks' }, [h('option', { value: 'recent', text: 'Recently updated' }), h('option', { value: 'name', text: 'Name' })]);
  const modeFilter = h('select', { 'aria-label': 'Filter by mode' }, [
    h('option', { value: 'all', text: 'All modes' }), h('option', { value: 'normal', text: 'Constructed' }),
    h('option', { value: 'pack', text: 'Limited' }), h('option', { value: 'anarchy', text: 'Anarchy' }),
  ]);
  const favoritesOnly = h('input', { type: 'checkbox', 'aria-label': 'Show favorites only' });
  const favoritesLabel = h('label', { className: 'deck-library__favorite-filter' }, [favoritesOnly, document.createTextNode(' Favorites')]);
  const rows = h('div', { className: 'deck-library__list' });
  const editor = h('section', { className: 'deck-library__editor', hidden: '' });
  const editName = h('input', { maxlength: '80', placeholder: 'Deck name', 'aria-label': 'Deck name' });
  const editNotes = h('textarea', { maxlength: '5000', placeholder: 'Private notes', 'aria-label': 'Private notes' });
  const coverPicker = h('select', { 'aria-label': 'Cover artwork' });
  const favoriteButton = h('button', { type: 'button', text: 'Add to favorites' });
  const versions = h('select', { 'aria-label': 'Saved deck versions' });
  const restoreVersionButton = h('button', { type: 'button', text: 'Restore version' });
  const visibility = h('select', { 'aria-label': 'Deck sharing' }, [
    h('option', { value: 'private', text: 'Private' }), h('option', { value: 'unlisted', text: 'Unlisted link' }), h('option', { value: 'public', text: 'Public' }),
  ]);
  const shareUrl = h('input', { readonly: '', 'aria-label': 'Share link' });
  const editorActions = h('div', { className: 'atlas-actions' });
  const openButton = h('button', { type: 'button', text: 'Open deck' });
  const saveButton = h('button', { type: 'button', text: 'Save details' });
  const shareButton = h('button', { type: 'button', text: 'Update sharing' });
  const copyLinkButton = h('button', { type: 'button', text: 'Copy link' });
  const archiveButton = h('button', { type: 'button', text: 'Archive' });
  const deleteButton = h('button', { type: 'button', text: 'Delete' });
  const duplicateButton = h('button', { type: 'button', text: 'Duplicate' });
  const copyConflictButton = h('button', { type: 'button', text: 'Save conflict as a copy' });
  editorActions.append(openButton, saveButton, favoriteButton, archiveButton, deleteButton, duplicateButton, copyConflictButton, restoreVersionButton, shareButton, copyLinkButton);
  editor.append(editName, editNotes, coverPicker, versions, visibility, shareUrl, editorActions);
  const newName = h('input', { maxlength: '80', placeholder: 'Name for current deck', 'aria-label': 'Name for current deck' });
  const accountDestination = h('option', { value: 'account', text: 'To my account' });
  const saveDestination = h('select', { 'aria-label': 'Save destination' }, [h('option', { value: 'device', text: 'On this device' }), accountDestination]);
  const saveCurrentButton = h('button', { type: 'button', text: 'Save current deck' });
  const exportButton = h('button', { type: 'button', text: 'Export local decks' });
  const importButton = h('button', { type: 'button', text: 'Choose local decks to import' });
  const importPicker = h('fieldset', { className: 'deck-library__imports', hidden: '' });
  const importChoices = h('div');
  const confirmImport = h('button', { type: 'button', text: 'Import selected' });
  importPicker.append(h('legend', { text: 'Copy selected guest decks to this account' }), importChoices, confirmImport);
  const close = h('button', { type: 'submit', text: 'Done' });
  form.append(title, search, sort, modeFilter, favoritesLabel, rows, editor, newName, saveDestination, saveCurrentButton, importButton, importPicker, exportButton, status, close);
  dialog.append(form); document.body.append(dialog);

  let localDecks = readLocalDecks(localStorage).decks;
  let cloudDecks = [];
  let pending = [];
  let conflicts = [];
  let selected = null;
  let activeCloudId = null;
  let activeAccountId = null;
  let syncTimer = null;

  function accountId() { const user = getAccount(); return user?.id || user?.discordId || null; }
  function persistLocal(message = 'Saved on this device.') {
    const result = writeLocalDecks(localDecks, localStorage);
    if (!result.ok) status.textContent = 'Deck library could not be saved on this device. Export the local decks or free storage space.';
    else if (message) status.textContent = message;
    return result.ok;
  }
  function persistAccount(message = '') {
    if (!activeAccountId) return false;
    const result = writeAccountDeckState(activeAccountId, { decks: cloudDecks, pending, conflicts }, localStorage);
    if (!result.ok) status.textContent = 'Account deck cache could not be saved on this device. Export local decks before closing.';
    else if (message) status.textContent = message;
    return result.ok;
  }
  function snapshot(deck = getWorkingDeck()) {
    return { mode: deck?.mode || 'normal', contents: { main: deck?.main || deck?.contents?.main || {}, resource: deck?.resource || deck?.contents?.resource || {} },
      casualPool: deck?.inventory || deck?.casualPool || {}, packsOpened: deck?.packsOpened || 0, catalogSha: deck?.catalogSha || null };
  }
  function guestSnapshot() { return snapshot(getGuestWorkingDeck?.()); }
  function cacheAccount() {
    const id = accountId();
    if (id === activeAccountId) return;
    accountDestination.disabled = !id;
    activeCloudId = null;
    selected = null;
    editor.hidden = true;
    activeAccountId = id; cloudDecks = []; pending = []; conflicts = [];
    if (!id) return;
    const cached = readAccountDeckState(id, localStorage);
    if (cached.failed) status.textContent = 'Saved account deck data could not be read. It was kept separate from guest decks.';
    cloudDecks = cached.decks || []; pending = cached.pending || []; conflicts = cached.conflicts || [];
  }

  function allItems() {
    return [...localDecks.map(deck => ({ ...deck, source: 'device' })),
      ...cloudDecks.map(deck => ({ ...cloudLocal(deck), source: 'account' })),
      ...conflicts.map(deck => ({ ...deck, source: 'conflict' }))];
  }
  function selectDeck(deck) {
    selected = deck;
    const value = deck.source === 'account' ? cloudDecks.find(item => item.id === deck.id) : deck;
    editName.value = value.name || '';
    editNotes.value = value.notes || '';
    visibility.value = value.visibility || 'private';
    shareUrl.value = value.shareToken && value.visibility !== 'private' ? `${location.origin}/share/${value.shareToken}` : '';
    const paths = [...new Set([...Object.keys(value.contents?.main || {}), ...Object.keys(value.contents?.resource || {})])].sort();
    coverPicker.replaceChildren(h('option', { value: '', text: 'No cover' }));
    if (value.cover && !paths.includes(value.cover)) coverPicker.append(h('option', { value: value.cover, text: `Current cover · ${value.cover}` }));
    for (const path of paths) coverPicker.append(h('option', { value: path, text: path }));
    coverPicker.value = value.cover || '';
    favoriteButton.textContent = value.favorite ? 'Remove favorite' : 'Add to favorites';
    editor.hidden = false;
    const isCloud = deck.source === 'account';
    saveButton.hidden = deck.source === 'conflict'; shareButton.hidden = !isCloud; copyLinkButton.hidden = !shareUrl.value;
    visibility.hidden = !isCloud; shareUrl.hidden = !isCloud; versions.hidden = !isCloud; restoreVersionButton.hidden = !isCloud;
    archiveButton.hidden = deck.source === 'conflict'; deleteButton.textContent = isCloud ? 'Delete from account' : 'Delete';
    copyConflictButton.hidden = deck.source !== 'conflict';
    duplicateButton.hidden = deck.source === 'conflict';
    versions.replaceChildren(h('option', { value: '', text: 'Loading saved versions…' }));
    if (isCloud) loadVersions(deck.id);
    render();
  }

  async function loadVersions(deckId) {
    try {
      const response = await fetchAccount(`/api/decks/${deckId}/versions`);
      if (selected?.id !== deckId || selected?.source !== 'account') return;
      versions.replaceChildren(...(response.versions || []).map(version => h('option', {
        value: version.revision, text: `Revision ${version.revision} · ${new Date((version.createdAt || 0) * 1000).toLocaleString()}`,
      })));
      restoreVersionButton.disabled = !versions.options.length;
    } catch (error) {
      if (selected?.id === deckId) { versions.replaceChildren(h('option', { value: '', text: 'Versions unavailable' })); status.textContent = error.message || 'Saved versions could not be loaded.'; }
    }
  }

  function openSelected() {
    if (!selected) return;
    const deck = selected.source === 'account' ? cloudDecks.find(item => item.id === selected.id) : selected;
    const value = deck.source === 'conflict' ? deck : deck;
    const contents = value.contents || { main: {}, resource: {} };
    const current = getWorkingDeck();
    const poolMissing = value.mode === 'pack' && !Object.keys(value.casualPool || {}).length;
    const keepCurrentPool = poolMissing && current?.mode === 'pack' && Object.keys(current.inventory || current.casualPool || {}).length;
    preserveWorking(value);
    activeCloudId = selected.source === 'account' ? selected.id : null;
    const pool = keepCurrentPool ? (current.inventory || current.casualPool) : (value.casualPool || {});
    applyWorkingDeck({ mode: value.mode, main: copy(contents.main || {}), resource: copy(contents.resource || {}),
      inventory: copy(pool), casualPool: copy(pool), packsOpened: keepCurrentPool ? current.packsOpened || 0 : value.packsOpened || 0, catalogSha: value.catalogSha });
    status.textContent = keepCurrentPool
      ? `Opened ${value.name}. Its shared Limited list has no pack pool, so your current pool was kept.`
      : poolMissing ? `Opened ${value.name}. This Limited list has no saved pack pool.` : `Opened ${value.name}.`;
  }

  function preserveWorking(nextDeck) {
    const current = getWorkingDeck();
    if (!hasCards(current)) return;
    const value = snapshot(current);
    const stable = stableDeckContents(value);
    if (JSON.stringify(stable) === JSON.stringify(stableDeckContents(nextDeck))) return;
    if (!Object.keys(stable.contents.main).length && !Object.keys(stable.contents.resource).length && !Object.keys(stable.casualPool).length) return;
    localDecks.unshift(createLocalDeck({ ...value, name: `Working copy · ${new Date().toLocaleString()}` }));
    persistLocal('Previous working deck saved on this device before switching.');
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    let values = allItems().filter(deck => (!favoritesOnly.checked || deck.favorite)
      && `${deck.name} ${deck.notes || ''}`.toLocaleLowerCase().includes(query)
      && (modeFilter.value === 'all' || deck.mode === modeFilter.value));
    values.sort(sort.value === 'name' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    rows.replaceChildren();
    if (!values.length) rows.append(h('p', { text: 'No saved decks yet.' }));
    for (const deck of values) {
      const row = h('button', { type: 'button', className: `deck-library__row${selected?.id === deck.id && selected?.source === deck.source ? ' is-selected' : ''}` });
      row.append(h('strong', { text: `${deck.favorite ? '★ ' : ''}${deck.name}` }), h('span', { text: `${MODE_NAMES[deck.mode] || 'Constructed'} · ${deck.source === 'device' ? 'On this device' : deck.source === 'conflict' ? 'Conflict copy' : 'Account'}${deck.archivedAt ? ' · Archived' : ''}${pending.some(item => item.deckId === deck.id) ? ' · Pending' : ''}` }));
      row.addEventListener('click', () => selectDeck(deck)); rows.append(row);
    }
  }

  async function loadCloud() {
    cacheAccount();
    if (!activeAccountId) return;
    try {
      const requestedAccount = activeAccountId;
      let after = null;
      const loaded = [];
      do {
        const query = new URLSearchParams({ includeArchived: '1' });
        if (after) query.set('after', after);
        const response = await fetchAccount(`/api/decks?${query}`);
        loaded.push(...(response.decks || []));
        after = response.after || null;
      } while (after);
      if (requestedAccount !== activeAccountId) return;
      const favoriteIds = new Set(cloudDecks.filter(deck => deck.favorite).map(deck => deck.id));
      cloudDecks = loaded.map(deck => ({ ...deck, favorite: favoriteIds.has(deck.id) }));
      persistAccount();
      await flushPending();
    } catch (error) { status.textContent = `${error.message || 'Account decks could not be refreshed.'} Cached account decks remain available.`; }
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
      } catch (error) {
        if (/changed elsewhere|revision|conflict/i.test(error.message || '')) {
          if (error.data?.current) cloudDecks = [error.data.current, ...cloudDecks.filter(deck => deck.id !== error.data.current.id)];
          const latest = [...pending].reverse().find(value => value.kind === 'patch' && value.deckId === item.deckId) || item;
          conflicts.push({ ...latest.localDeck, id: `conflict-${latest.key}`, source: 'conflict', pendingKey: latest.key, conflictMessage: error.message });
          pending = pending.filter(value => !(value.kind === 'patch' && value.deckId === item.deckId));
        }
        break;
      }
    }
    persistAccount();
  }

  async function saveSelected() {
    if (!selected) return;
    const isCloud = selected.source === 'account';
    const deck = isCloud ? cloudDecks.find(value => value.id === selected.id) : localDecks.find(value => value.id === selected.id);
    if (!deck) return;
    const fields = { name: editName.value.trim() || 'Untitled deck', notes: editNotes.value, cover: coverPicker.value || null };
    if (!isCloud) {
      deck.name = fields.name; deck.notes = fields.notes; deck.updatedAt = new Date().toISOString();
      persistLocal('Deck details saved on this device.'); render(); return;
    }
    const body = { ...fields, expectedRevision: deck.revision, operationKey: operationKey() };
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}`, { method: 'PATCH', body });
      Object.assign(deck, response.deck || response); persistAccount('Account deck saved.'); selectDeck({ ...cloudLocal(deck), source: 'account' });
    } catch (error) {
      pending.push({ key: body.operationKey, kind: 'patch', deckId: deck.id, body, localDeck: { ...cloudLocal(deck), ...fields } });
      persistAccount('Account update saved as pending on this device.'); render();
    }
  }

  async function archiveSelected() {
    if (!selected) return;
    const isCloud = selected.source === 'account';
    const deck = isCloud ? cloudDecks.find(value => value.id === selected.id) : localDecks.find(value => value.id === selected.id);
    if (!deck) return;
    const value = deck.archivedAt ? null : Math.floor(Date.now() / 1000);
    if (!isCloud) { deck.archivedAt = value ? new Date(value * 1000).toISOString() : null; persistLocal(value ? 'Deck archived.' : 'Deck restored.'); render(); return; }
    const body = { archivedAt: value, expectedRevision: deck.revision, operationKey: operationKey() };
    try { const response = await fetchAccount(`/api/decks/${deck.id}`, { method: 'PATCH', body }); Object.assign(deck, response.deck || response); persistAccount(value ? 'Deck archived.' : 'Deck restored.'); }
    catch (error) { status.textContent = error.message || 'Deck could not be updated.'; }
    render();
  }

  async function deleteSelected() {
    if (!selected || !window.confirm(`Delete “${selected.name}”${selected.source === 'account' ? ' from your account' : ' from this device'}?`)) return;
    if (selected.source === 'account') {
      try { await fetchAccount(`/api/decks/${selected.id}?permanent=1`, { method: 'DELETE' }); cloudDecks = cloudDecks.filter(deck => deck.id !== selected.id); persistAccount('Account deck deleted.'); }
      catch (error) { status.textContent = error.message || 'Deck could not be deleted.'; return; }
    } else if (selected.source === 'conflict') conflicts = conflicts.filter(deck => deck.id !== selected.id);
    else localDecks = localDecks.filter(deck => deck.id !== selected.id);
    selected = null; editor.hidden = true; persistLocal('Deck deleted.'); persistAccount(); render();
  }

  async function updateShare() {
    const deck = cloudDecks.find(value => value.id === selected?.id);
    if (!deck) return;
    const body = { visibility: visibility.value, expectedRevision: deck.revision, operationKey: operationKey() };
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}/share`, { method: 'POST', body });
      Object.assign(deck, response.deck || response); persistAccount('Sharing settings updated.'); selectDeck({ ...cloudLocal(deck), source: 'account' });
    } catch (error) { status.textContent = error.message || 'Sharing settings could not be updated.'; }
  }

  async function saveConflictCopy() {
    if (!selected || selected.source !== 'conflict') return;
    const local = selected;
    const body = { mode: local.mode, name: `${local.name} (copy)`.slice(0, 80), notes: local.notes || '', contents: local.contents,
      casualPool: local.casualPool, packsOpened: local.packsOpened || 0, catalogSha: local.catalogSha, operationKey: operationKey(),
      importKey: importKey(activeAccountId, local.id) };
    try {
      const response = await fetchAccount('/api/decks', { method: 'POST', body });
      cloudDecks.unshift(response.deck || response); conflicts = conflicts.filter(deck => deck.id !== local.id); persistAccount('Conflict saved as a separate account deck.'); render();
    } catch (error) { status.textContent = error.message || 'Could not save the conflict copy. It remains on this device.'; }
  }

  function toggleFavorite() {
    if (!selected) return;
    const list = selected.source === 'account' ? cloudDecks : selected.source === 'conflict' ? conflicts : localDecks;
    const deck = list.find(item => item.id === selected.id);
    if (!deck) return;
    deck.favorite = !deck.favorite;
    favoriteButton.textContent = deck.favorite ? 'Remove favorite' : 'Add to favorites';
    if (selected.source === 'device') persistLocal('Favorite updated on this device.');
    else persistAccount('Favorite updated on this device.');
    selected = { ...deck, source: selected.source };
    render();
  }

  async function restoreVersion() {
    const deck = cloudDecks.find(value => value.id === selected?.id);
    const revision = Number(versions.value);
    if (!deck || !Number.isSafeInteger(revision) || revision < 1) return;
    const body = { revision, expectedRevision: deck.revision, operationKey: operationKey() };
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}/restore`, { method: 'POST', body });
      Object.assign(deck, response.deck || response);
      persistAccount(`Restored revision ${revision} as a new saved version.`);
      if (activeCloudId === deck.id) {
        preserveWorking(deck);
        applyWorkingDeck({ mode: deck.mode, main: copy(deck.contents.main || {}), resource: copy(deck.contents.resource || {}),
          inventory: copy(deck.casualPool || {}), casualPool: copy(deck.casualPool || {}), packsOpened: deck.packsOpened || 0, catalogSha: deck.catalogSha });
      }
      selectDeck({ ...cloudLocal(deck), source: 'account' });
    } catch (error) { status.textContent = error.message || 'Version could not be restored.'; }
  }

  function prepareImport() {
    cacheAccount();
    if (!activeAccountId) { status.textContent = 'Sign in to copy selected decks to your account.'; return; }
    const candidates = selectedImportPreview(localDecks.filter(deck => !deck.archivedAt), guestSnapshot());
    importChoices.replaceChildren();
    for (const item of candidates) {
      const checkbox = h('input', { type: 'checkbox', value: item.id, checked: 'checked' });
      importChoices.append(h('label', {}, [checkbox, document.createTextNode(` ${item.name} · ${MODE_NAMES[item.mode]}`)]));
    }
    importPicker.hidden = false;
  }

  async function importSelected() {
    if (!activeAccountId) return;
    const picked = new Set([...importChoices.querySelectorAll('input:checked')].map(input => input.value));
    const currentGuest = guestSnapshot();
    const candidates = selectedImportPreview(localDecks.filter(deck => !deck.archivedAt), currentGuest).filter(item => picked.has(item.id));
    for (const item of candidates) {
      const currentId = item.current ? await snapshotImportId(currentGuest) : null;
      const deck = item.current ? createLocalDeck({ ...currentGuest, name: item.name }, { id: currentId }) : localDecks.find(value => value.id === item.id);
      if (!deck) continue;
      const body = { name: deck.name, mode: deck.mode, notes: deck.notes, contents: deck.contents, casualPool: deck.casualPool,
        packsOpened: deck.packsOpened, catalogSha: deck.catalogSha, operationKey: importKey(activeAccountId, deck.id), importKey: importKey(activeAccountId, deck.id) };
      try { const response = await fetchAccount('/api/decks', { method: 'POST', body }); cloudDecks.unshift(response.deck || response); }
      catch { pending.push({ key: body.operationKey, kind: 'create', body, localDeck: deck }); }
    }
    persistAccount('Selected decks copied to your account or queued until you reconnect.'); importPicker.hidden = true; render();
  }

  async function saveCurrent() {
    cacheAccount();
    const working = getWorkingDeck();
    if (!hasCards(working)) {
      status.textContent = 'Add cards or open packs before saving.'; return false;
    }
    const deck = createLocalDeck({ ...snapshot(working), name: newName.value.trim() || 'Untitled deck' });
    if (saveDestination.value !== 'account') {
      localDecks.unshift(deck); newName.value = ''; persistLocal('Deck saved on this device.'); render(); return true;
    }
    if (!activeAccountId) { status.textContent = 'Sign in before saving a deck to your account.'; return false; }
    const body = { name: deck.name, mode: deck.mode, notes: deck.notes, contents: deck.contents, casualPool: deck.casualPool,
      packsOpened: deck.packsOpened, catalogSha: deck.catalogSha, operationKey: operationKey() };
    try {
      const response = await fetchAccount('/api/decks', { method: 'POST', body });
      cloudDecks.unshift(response.deck || response); newName.value = ''; persistAccount('Deck saved to your account.'); render(); return true;
    } catch {
      pending.push({ key: body.operationKey, kind: 'create', body, localDeck: deck });
      newName.value = ''; persistAccount('Account save is pending. Your draft is kept on this device.'); render(); return false;
    }
  }

  async function duplicateSelected() {
    if (!selected) return;
    const deck = selected.source === 'account' ? cloudDecks.find(value => value.id === selected.id) : selected;
    if (!deck) return;
    const name = `${deck.name} copy`.slice(0, 80);
    if (selected.source !== 'account') {
      const { id, cloudId, revision, archivedAt, ...data } = deck;
      localDecks.unshift(createLocalDeck({ ...data, name, archivedAt: null }));
      persistLocal('Deck duplicated on this device.'); render(); return;
    }
    try {
      const response = await fetchAccount(`/api/decks/${deck.id}/copy`, { method: 'POST', body: { name, operationKey: operationKey() } });
      cloudDecks.unshift(response.deck || response); persistAccount('Account deck duplicated.'); render();
    } catch (error) { status.textContent = error.message || 'Deck could not be duplicated.'; }
  }

  async function prepareSignout() {
    await flushPending();
    if (!pending.length && !conflicts.length) return true;
    status.textContent = 'Resolve pending deck saves and conflict copies before signing out.';
    if (!dialog.open) dialog.showModal();
    render();
    return false;
  }

  function trackWorkingDeck(state = getWorkingDeck()) {
    if (!activeCloudId || !activeAccountId) return false;
    const deck = cloudDecks.find(value => value.id === activeCloudId);
    if (!deck) return false;
    const value = snapshot(state);
    if (value.mode !== deck.mode) {
      activeCloudId = null;
      status.textContent = 'Deck sync paused because the working mode changed.';
      return false;
    }
    const current = stableDeckContents({ ...value, contents: value.contents, casualPool: value.casualPool });
    const saved = stableDeckContents({ ...deck, contents: deck.contents, casualPool: deck.casualPool });
    if (JSON.stringify(current) === JSON.stringify(saved)) return false;
    const body = { ...value, expectedRevision: deck.revision, operationKey: operationKey() };
    pending = pending.filter(item => !(item.kind === 'patch' && item.deckId === deck.id));
    pending.push({ key: body.operationKey, kind: 'patch', deckId: deck.id, body, localDeck: { ...cloudLocal(deck), ...value } });
    persistAccount('Deck changes are pending sync.');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { flushPending().then(render); }, 700);
    return true;
  }

  openButton.addEventListener('click', openSelected);
  saveButton.addEventListener('click', saveSelected);
  shareButton.addEventListener('click', updateShare);
  copyLinkButton.addEventListener('click', async () => { try { await navigator.clipboard.writeText(shareUrl.value); status.textContent = 'Share link copied.'; } catch { shareUrl.select(); status.textContent = 'Select and copy the share link.'; } });
  archiveButton.addEventListener('click', archiveSelected);
  deleteButton.addEventListener('click', deleteSelected);
  duplicateButton.addEventListener('click', duplicateSelected);
  favoriteButton.addEventListener('click', toggleFavorite);
  restoreVersionButton.addEventListener('click', restoreVersion);
  copyConflictButton.addEventListener('click', saveConflictCopy);
  saveCurrentButton.addEventListener('click', saveCurrent);
  exportButton.addEventListener('click', () => {
    const file = new Blob([JSON.stringify({ version: 1, decks: localDecks,
      account: activeAccountId ? { decks: cloudDecks, pending, conflicts } : undefined }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file); const link = h('a', { href: url, download: 'atlas-decks.json' }); link.click(); URL.revokeObjectURL(url);
    status.textContent = 'Local decks exported as JSON.';
  });
  importButton.addEventListener('click', prepareImport); confirmImport.addEventListener('click', importSelected);
  search.addEventListener('input', render); sort.addEventListener('change', render); modeFilter.addEventListener('change', render); favoritesOnly.addEventListener('change', render);
  trigger.addEventListener('click', async () => { cacheAccount(); render(); dialog.showModal(); await loadCloud(); });
  document.addEventListener('atlas-account-change', () => { cacheAccount(); render(); });
  render();
  return { dialog, refresh: loadCloud, trackWorkingDeck, syncPending: flushPending, prepareSignout, saveCurrent,
    clearAccountCache: accountId => clearAccountDeckCache(accountId, localStorage), get decks() { return localDecks; } };
}
