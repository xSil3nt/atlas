import { atlasAccount, accountRequest } from './account-menu.js';
import { repoUrl } from './cards-source.js';
import { validateCardCatalog, validateCardChanges, validateCardPath, inspectPng } from './card-editor-validation.js';

const RESOURCES = ['Blood', 'Heart', 'Brain', 'Soul', 'Eye'];
const CARD_FIELDS = ['name', 'id', 'deck', 'group', 'type', 'rarity', 'resources', 'cost', 'subtypes', 'keywords', 'abilityText', 'might', 'vigor', 'artist', 'path'];
const EDITABLE_TEXT = ['name', 'id', 'group', 'type', 'rarity', 'artist'];
const MAX_ART_BYTES = 1024 * 1024;

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function control(labelText, input) {
  const wrapper = element('label', 'card-editor-field');
  wrapper.append(element('span', '', labelText), input);
  return wrapper;
}

function textInput(value = '', name = '') {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value ?? '';
  if (name) input.name = name;
  return input;
}

function copy(value) { return JSON.parse(JSON.stringify(value)); }

function operationId() {
  return globalThis.crypto?.randomUUID?.() ?? `card-edit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function cardImageUrl(path) {
  return path ? repoUrl(path) : '';
}

function setStatus(target, message, kind = '') {
  target.textContent = message;
  target.dataset.state = kind;
}

function cardCaption(card) {
  return [card.name || 'Unnamed card', card.id ? `#${card.id}` : '', card.group || card.deck || ''].filter(Boolean).join(' · ');
}

function defaultCard() {
  return {
    name: '', id: '', deck: 'main', group: 'Blood', type: 'Creation', rarity: 'Common',
    resources: ['Blood'], cost: { Blood: 0 }, subtypes: [], keywords: [], abilityText: '',
    might: 0, vigor: 0, artist: '', path: '',
  };
}

function readCardForm(form, original) {
  const card = { ...copy(original ?? {}), ...Object.fromEntries(EDITABLE_TEXT.map(key => [key,
    key === 'id' ? form.elements.namedItem(key).value : form.elements.namedItem(key).value.trim()])) };
  card.deck = form.elements.deck.value;
  card.path = form.elements.path.value.trim().normalize('NFC');
  const checked = new Set([...form.querySelectorAll('[name="resources"]:checked')].map(input => input.value));
  card.resources = [...(original?.resources ?? []).filter(resource => !RESOURCES.includes(resource) || checked.delete(resource)), ...checked];
  card.cost = { ...original?.cost };
  for (const resource of RESOURCES) {
    const raw = form.elements[`cost-${resource}`].value;
    if (raw === '') delete card.cost[resource];
    else card.cost[resource] = Number(raw);
  }
  for (const field of ['subtypes', 'keywords']) {
    card[field] = form.elements[field].value.split(',').map(value => value.trim()).filter(Boolean);
  }
  card.abilityText = form.elements.abilityText.value;
  for (const field of ['might', 'vigor']) {
    const raw = form.elements[field].value;
    card[field] = raw === '' ? null : Number(raw);
  }
  return card;
}

function fillForm(form, card) {
  for (const field of EDITABLE_TEXT) form.elements[field].value = card[field] ?? '';
  form.elements.deck.value = card.deck ?? 'main';
  form.elements.path.value = card.path ?? '';
  for (const resource of RESOURCES) {
    form.querySelector(`[name="resources"][value="${resource}"]`).checked = card.resources?.includes(resource) ?? false;
    form.elements[`cost-${resource}`].value = card.cost?.[resource] ?? '';
  }
  for (const field of ['subtypes', 'keywords']) form.elements[field].value = (card[field] ?? []).join(', ');
  form.elements.abilityText.value = card.abilityText ?? '';
  for (const field of ['might', 'vigor']) form.elements[field].value = card[field] ?? '';
}

function makeField(form, label, key, value = '') {
  const input = textInput(value, key);
  form.append(control(label, input));
  return input;
}

/**
 * Mounts the admin card editor in a supplied container. `uploadImage` must use the
 * signed-in account's CSRF header and POST the file bytes to /api/admin/cards/image.
 */
export function mountCardEditor({
  root = document.getElementById('admin-card-editor'),
  request = accountRequest,
  uploadImage = ({ operationId: id, path, bytes, sha256: hash, baseSha }) => request('/api/admin/cards/image', {
    method: 'POST', body: new Blob([bytes], { type: 'image/png' }), headers: {
      'Content-Type': 'image/png', 'X-Atlas-Operation': id, 'X-Atlas-Path': path, 'X-Atlas-SHA256': hash,
      'X-Atlas-Base-Sha': baseSha,
    },
  }),
  canEdit = () => atlasAccount()?.role === 'Admin' || atlasAccount()?.role === 'admin',
} = {}) {
  if (!root) throw new Error('Card editor needs a mount element.');
  let metadata = null;
  let headSha = '';
  let publishedDeckReferences = {};
  let publishedDeckReferencesComplete = true;
  let selectedPath = '';
  let draftKind = 'edit';
  let pickedImage = null;
  let previewUrl = '';
  let dirty = false;
  let bulkMode = false;
  let bulkFiles = [];
  let bulkPlan = [];
  const bulkSelected = new Set();

  root.replaceChildren();
  root.classList.add('atlas-panel', 'card-editor');

  const header = element('header', 'card-editor-header');
  const heading = element('h1', '', 'Card editor');
  const status = element('p', 'card-editor-status');
  status.setAttribute('role', 'status');
  const toolbar = element('div', 'card-editor-toolbar');
  const search = textInput('', 'search');
  search.type = 'search';
  search.placeholder = 'Search cards';
  search.setAttribute('aria-label', 'Search cards');
  const deckFilter = document.createElement('select');
  deckFilter.setAttribute('aria-label', 'Filter by deck');
  for (const [value, label] of [['', 'All decks'], ['main', 'Main'], ['corpse', 'Corpse']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; deckFilter.append(option);
  }
  const refresh = element('button', 'card-editor-refresh', 'Refresh catalogue'); refresh.type = 'button';
  const bulkToggle = element('button', 'card-editor-bulk-toggle', 'Bulk replace art'); bulkToggle.type = 'button';
  const add = element('button', 'card-editor-add', 'Add card'); add.type = 'button';
  toolbar.append(search, deckFilter, refresh, bulkToggle, add);
  header.append(heading, status, toolbar);

  const layout = element('div', 'card-editor-layout');
  const results = element('section', 'card-editor-results');
  results.setAttribute('aria-label', 'Cards');
  const count = element('p', 'card-editor-count');
  const list = element('div', 'card-editor-list');
  list.setAttribute('role', 'list');
  const bulkPanel = element('section', 'card-editor-bulk');
  bulkPanel.hidden = true;
  bulkPanel.setAttribute('aria-label', 'Bulk artwork replacement');
  bulkPanel.append(element('h2', 'card-editor-section-title', 'Replace selected artwork'));
  bulkPanel.append(element('p', 'card-editor-bulk-hint', 'Select cards, then choose PNGs with matching filenames. Folder paths are used when available.'));
  const bulkFilesInput = document.createElement('input');
  bulkFilesInput.type = 'file'; bulkFilesInput.accept = 'image/png,.png'; bulkFilesInput.multiple = true;
  bulkFilesInput.setAttribute('aria-label', 'Choose multiple replacement PNG files');
  const bulkPlanList = element('ul', 'card-editor-bulk-plan');
  const bulkStatus = element('p', 'card-editor-bulk-status'); bulkStatus.setAttribute('role', 'status');
  const bulkCommit = element('button', 'card-editor-bulk-commit', 'Review and replace'); bulkCommit.type = 'button'; bulkCommit.disabled = true;
  const bulkCancel = element('button', 'card-editor-bulk-cancel', 'Cancel'); bulkCancel.type = 'button';
  const bulkActions = element('div', 'card-editor-actions atlas-actions'); bulkActions.append(bulkCommit, bulkCancel);
  bulkPanel.append(bulkFilesInput, bulkPlanList, bulkStatus, bulkActions);
  results.append(count, list, bulkPanel);

  const editor = element('section', 'card-editor-workspace');
  editor.setAttribute('aria-label', 'Selected card');
  const empty = element('p', 'card-editor-empty', 'Select a card to edit, or add a new card.');
  editor.append(empty);
  layout.append(results, editor);
  root.append(header, layout);

  function cards() { return Array.isArray(metadata?.cards) ? metadata.cards : []; }

  function renderList() {
    if (!metadata) return;
    const query = search.value.trim().toLocaleLowerCase();
    const matching = cards().filter(card => {
      const textMatch = !query || [card.name, card.id, card.group, card.type, card.artist, card.abilityText, ...(card.keywords ?? []), ...(card.subtypes ?? [])]
        .filter(Boolean).join(' ').toLocaleLowerCase().includes(query);
      return textMatch && (!deckFilter.value || card.deck === deckFilter.value);
    });
    list.replaceChildren();
    count.textContent = `${matching.length} of ${cards().length} cards`;
    for (const card of matching) {
      const row = element('div', 'card-editor-row');
      row.setAttribute('role', 'listitem');
      if (bulkMode) {
        const checkLabel = element('label', 'card-editor-bulk-select');
        const check = document.createElement('input'); check.type = 'checkbox'; check.checked = bulkSelected.has(card.path);
        check.setAttribute('aria-label', `Select ${card.path} for bulk artwork replacement`);
        check.addEventListener('change', () => {
          if (check.checked) bulkSelected.add(card.path); else bulkSelected.delete(card.path);
          resetBulkPlan();
        if (bulkFiles.length) previewBulkReplacement();
        });
        checkLabel.append(check, document.createTextNode('Select'));
        row.append(checkLabel);
      }
      const select = element('button', 'card-editor-select'); select.type = 'button';
      select.setAttribute('aria-pressed', String(card.path === selectedPath));
      const image = element('img', 'card-editor-thumb'); image.alt = ''; image.loading = 'lazy'; image.src = cardImageUrl(card.path);
      image.onerror = () => { image.hidden = true; };
      const caption = element('span', 'card-editor-caption', cardCaption(card));
      select.append(image, caption);
      select.addEventListener('click', () => selectCard(card.path));
      row.append(select);
      list.append(row);
    }
    if (!matching.length) list.append(element('p', 'card-editor-no-results', query ? 'No matching cards.' : 'No cards in this deck.'));
    bulkToggle.textContent = bulkMode ? `Bulk replace art (${bulkSelected.size})` : 'Bulk replace art';
  }

  function resetBulkPlan(message = '') {
    bulkPlan = [];
    bulkPlanList.replaceChildren();
    bulkCommit.disabled = true;
    setStatus(bulkStatus, message || `${bulkSelected.size} card${bulkSelected.size === 1 ? '' : 's'} selected.`);
  }

  function updateBulkReadiness() {
    const assigned = bulkPlan.map(item => item.card?.path).filter(Boolean);
    const exactlyMapped = assigned.length === bulkSelected.size
      && new Set(assigned).size === bulkSelected.size
      && [...bulkSelected].every(path => assigned.includes(path));
    bulkCommit.disabled = !exactlyMapped || bulkPlan.length !== bulkFiles.length;
    if (exactlyMapped) setStatus(bulkStatus, `${bulkPlan.length} artwork replacements ready for one commit.`);
    else setStatus(bulkStatus, 'Choose one selected path for each file, with no path repeated.');
  }

  async function previewBulkReplacement() {
    resetBulkPlan();
    const selectedCards = cards().filter(card => bulkSelected.has(card.path));
    if (!selectedCards.length) return setStatus(bulkStatus, 'Select at least one card.');
    if (selectedCards.length > 20) return setStatus(bulkStatus, 'Replace up to 20 images in one commit.', 'error');
    if (bulkFiles.length !== selectedCards.length) return setStatus(bulkStatus, `Choose ${selectedCards.length} PNG file${selectedCards.length === 1 ? '' : 's'} for the selected cards.`, 'error');

    const planned = [];
    for (const file of bulkFiles) {
      const relative = (file.webkitRelativePath || '').replaceAll('\\', '/');
      const pathMatches = relative ? selectedCards.filter(card => relative === card.path || relative.endsWith(`/${card.path}`)) : [];
      const matches = pathMatches.length ? pathMatches : selectedCards.filter(card => card.path.split('/').at(-1) === file.name);
      if (!matches.length) return setStatus(bulkStatus, `No selected card matches “${file.name}”.`, 'error');
      if (file.size > MAX_ART_BYTES) return setStatus(bulkStatus, `${file.name} exceeds the 1 MiB image limit.`, 'error');
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const dimensions = inspectPng(bytes);
        planned.push({ card: matches.length === 1 ? matches[0] : null, matches, file, bytes, dimensions });
      } catch (error) {
        return setStatus(bulkStatus, `${file.name}: ${error.message || 'invalid PNG'}`, 'error');
      }
    }
    bulkPlan = planned;
    bulkPlanList.replaceChildren();
    for (const item of bulkPlan) {
      const row = element('li', 'card-editor-bulk-plan-row');
      row.append(element('span', '', `${item.file.name} · ${item.dimensions.width} × ${item.dimensions.height}`));
      const target = document.createElement('select'); target.setAttribute('aria-label', `Target path for ${item.file.name}`);
      const choose = document.createElement('option'); choose.value = ''; choose.textContent = 'Choose target path'; target.append(choose);
      for (const card of item.matches) {
        const option = document.createElement('option'); option.value = card.path; option.textContent = card.path; target.append(option);
      }
      target.value = item.card?.path ?? '';
      target.addEventListener('change', () => {
        item.card = item.matches.find(card => card.path === target.value) ?? null;
        updateBulkReadiness();
      });
      row.append(target);
      bulkPlanList.append(row);
    }
    updateBulkReadiness();
  }

  async function commitBulkReplacement() {
    if (!bulkPlan.length || bulkPlan.length > 20) return;
    if (dirty) {
      if (!window.confirm('Discard the current card draft before replacing artwork?')) return;
      dirty = false; selectedPath = ''; clearEditor(); renderList();
    }
    const summary = bulkPlan.map(item => `${item.card.name} — ${item.card.path}`).join('\n');
    if (!window.confirm(`Replace artwork for ${bulkPlan.length} selected card${bulkPlan.length === 1 ? '' : 's'} in one commit?\n\n${summary}`)) return;
    const op = operationId();
    bulkCommit.disabled = true;
    setStatus(bulkStatus, 'Uploading replacement artwork…');
    try {
      const images = [];
      for (const item of bulkPlan) {
        const hash = await sha256(item.bytes);
        await uploadImage({ operationId: op, path: item.card.path, bytes: item.bytes, sha256: hash, baseSha: headSha, file: item.file });
        images.push({ path: item.card.path, sha256: hash });
      }
      const result = await request('/api/admin/cards/commit', {
        method: 'POST',
        body: {
          operationId: op,
          baseSha: headSha,
          message: `Replace artwork for ${bulkPlan.length} cards`,
          changes: [{ path: 'metadata.json', content: JSON.stringify(metadata, null, 2) }],
          images,
        },
      });
      setStatus(bulkStatus, result.status === 'saved-pending-sync' ? 'Saved to GitHub, refresh pending.' : 'Artwork saved in one commit.');
      dirty = false;
      bulkSelected.clear(); bulkFiles = []; bulkPlan = []; bulkFilesInput.value = '';
      bulkMode = false; bulkPanel.hidden = true;
      renderList();
      await loadCatalogue({ preserveDraft: false });
    } catch (error) {
      setStatus(bulkStatus, `${error.message || 'Bulk replacement failed.'} The selected files and path mapping are still here.`, 'error');
      bulkCommit.disabled = false;
    }
  }

  bulkToggle.addEventListener('click', () => {
    if (!bulkMode && dirty) {
      if (!window.confirm('Discard the current card draft to open bulk artwork replacement?')) return;
      dirty = false; selectedPath = ''; clearEditor();
    }
    bulkMode = !bulkMode;
    bulkPanel.hidden = !bulkMode;
    if (!bulkMode) { bulkSelected.clear(); bulkFiles = []; bulkFilesInput.value = ''; resetBulkPlan(); }
    renderList();
  });
  bulkFilesInput.addEventListener('change', async () => {
    bulkFiles = [...(bulkFilesInput.files ?? [])];
    await previewBulkReplacement();
  });
  bulkCommit.addEventListener('click', commitBulkReplacement);
  bulkCancel.addEventListener('click', () => {
    bulkMode = false; bulkPanel.hidden = true; bulkSelected.clear(); bulkFiles = []; bulkFilesInput.value = '';
    resetBulkPlan(); renderList();
  });

  function clearEditor() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    pickedImage = null;
    editor.replaceChildren(element('p', 'card-editor-empty', 'Select a card to edit, or add a new card.'));
  }

  function selectCard(path) {
    if (dirty && !window.confirm('Discard the unsaved card edits?')) return;
    const card = cards().find(item => item.path === path);
    if (!card) return;
    selectedPath = path;
    draftKind = 'edit';
    dirty = false;
    renderList();
    renderForm(copy(card));
  }

  function renderForm(original) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    pickedImage = null;
    editor.replaceChildren();
    const form = element('form', 'card-editor-form');
    form.noValidate = true;
    const actions = element('div', 'card-editor-actions atlas-actions');
    const liveNotice = element('p', 'card-editor-form-status'); liveNotice.setAttribute('role', 'status');
    const art = element('img', 'card-editor-art'); art.alt = 'Card artwork preview';
    art.src = cardImageUrl(original.path);
    const artPicker = document.createElement('input'); artPicker.type = 'file'; artPicker.accept = 'image/png,.png'; artPicker.name = 'art'; artPicker.setAttribute('aria-label', 'Replace card art with PNG');
    const artLabel = control('Artwork (PNG)', artPicker);
    artLabel.classList.add('card-editor-art-input');
    const metadataHeading = element('h2', 'card-editor-section-title', draftKind === 'add' ? 'New card' : 'Card metadata');
    form.append(metadataHeading, art, artLabel);

    const fields = element('div', 'card-editor-fields');
    for (const key of EDITABLE_TEXT) {
      const input = makeField(fields, key === 'id' ? 'Printed ID' : key[0].toUpperCase() + key.slice(1), key, original[key]);
      if (['group', 'type', 'rarity', 'artist'].includes(key)) {
        const suggestions = element('datalist');
        suggestions.id = `card-editor-${key}-suggestions`;
        const values = new Set(cards().map(card => card[key]).filter(value => typeof value === 'string' && value.trim()));
        if (original[key]) values.add(original[key]);
        for (const value of values) {
          const option = document.createElement('option'); option.value = value; suggestions.append(option);
        }
        input.setAttribute('list', suggestions.id);
        fields.append(suggestions);
      }
    }
    const deck = document.createElement('select'); deck.name = 'deck';
    for (const [value, label] of [['main', 'Main'], ['corpse', 'Corpse']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; deck.append(option);
    }
    fields.append(control('Deck', deck));
    const path = makeField(fields, 'Repository path', 'path', original.path);
    for (const key of ['subtypes', 'keywords']) makeField(fields, key === 'subtypes' ? 'Subtypes' : 'Keywords', key, (original[key] ?? []).join(', '));
    form.append(fields);

    const resourceGroup = element('fieldset', 'card-editor-resources');
    resourceGroup.append(element('legend', '', 'Resources'));
    for (const resource of RESOURCES) {
      const input = document.createElement('input'); input.type = 'checkbox'; input.name = 'resources'; input.value = resource;
      const label = element('label', 'card-editor-check'); label.append(input, document.createTextNode(resource)); resourceGroup.append(label);
    }
    form.append(resourceGroup);

    const costs = element('fieldset', 'card-editor-costs');
    costs.append(element('legend', '', 'Cost'));
    for (const resource of RESOURCES) {
      const input = document.createElement('input'); input.type = 'number'; input.min = '0'; input.step = '1'; input.name = `cost-${resource}`; input.setAttribute('aria-label', `${resource} cost`);
      costs.append(control(resource, input));
    }
    form.append(costs);

    const ability = document.createElement('textarea'); ability.name = 'abilityText'; ability.rows = 6; ability.setAttribute('aria-label', 'Ability text'); ability.value = original.abilityText ?? '';
    form.append(control('Ability text', ability));
    const stats = element('div', 'card-editor-stats');
    for (const key of ['might', 'vigor']) {
      const input = document.createElement('input'); input.type = 'number'; input.step = '1'; input.min = '0'; input.name = key; input.setAttribute('aria-label', key[0].toUpperCase() + key.slice(1));
      stats.append(control(key[0].toUpperCase() + key.slice(1), input));
    }
    form.append(stats);
    fillForm(form, original);

    artPicker.addEventListener('change', async () => {
      const file = artPicker.files?.[0];
      pickedImage = null;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      if (!file) { art.src = cardImageUrl(original.path); return; }
      if (file.size > MAX_ART_BYTES) {
        artPicker.value = ''; setStatus(liveNotice, 'PNG must be 1 MiB or smaller.', 'error'); return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await inspectPng(bytes);
        pickedImage = { file, bytes };
        previewUrl = URL.createObjectURL(file);
        art.src = previewUrl;
        setStatus(liveNotice, `${file.name} · ${Math.round(file.size / 1024)} KiB`, '');
        dirty = true;
      } catch (error) {
        artPicker.value = ''; setStatus(liveNotice, error.message || 'This file is not a valid PNG.', 'error');
      }
    });

    form.addEventListener('input', event => {
      if (event.target !== artPicker && !event.target.closest('.card-editor-restore')) dirty = true;
    });
    form.addEventListener('change', event => { if (event.target !== artPicker && !event.target.closest('.card-editor-restore')) dirty = true; });

    const save = element('button', 'card-editor-save', 'Review and save'); save.type = 'submit';
    actions.append(save);
    if (draftKind === 'edit') {
      const duplicate = element('button', 'card-editor-duplicate', 'Duplicate'); duplicate.type = 'button';
      const remove = element('button', 'card-editor-remove', 'Remove'); remove.type = 'button';
      duplicate.addEventListener('click', () => {
        const candidate = readCardForm(form, original);
        const pathValue = candidate.path;
        draftKind = 'add'; selectedPath = '';
        candidate.name = `${candidate.name} Copy`;
        candidate.path = pathValue.replace(/\.png$/i, ' Copy.png');
        renderForm(candidate); dirty = true;
      });
      remove.addEventListener('click', () => {
        const references = publishedDeckReferences[original.path] ?? [];
        const deckNames = references.map(deck => `${deck.name || 'Untitled deck'}${deck.visibility ? ` (${deck.visibility})` : ''}`);
        const impact = deckNames.length ? `Referenced by ${deckNames.length} published deck${deckNames.length === 1 ? '' : 's'}:\n${deckNames.join('\n')}` : 'No published deck references were found.';
        const coverage = publishedDeckReferencesComplete ? '' : '\nThe reference scan was capped; this list may be incomplete.';
        if (!window.confirm(`Remove ${original.name || 'this card'}?\n${original.path}\n\n${impact}${coverage}\n\nThis creates one catalogue commit.`)) return;
        removeCard(original);
      });
      actions.append(duplicate, remove);
    }
    const cancel = element('button', 'card-editor-cancel', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', () => {
      if (dirty && !window.confirm('Discard the unsaved card edits?')) return;
      dirty = false; selectedPath = ''; clearEditor(); renderList();
    });
    actions.append(cancel);
    form.append(liveNotice, actions);

    const restorePanel = element('section', 'card-editor-restore');
    restorePanel.append(element('h2', 'card-editor-section-title', 'Restore from revision'));
    const sourceSha = textInput('', 'sourceSha');
    sourceSha.autocomplete = 'off'; sourceSha.spellcheck = false; sourceSha.placeholder = '40 character commit SHA';
    sourceSha.maxLength = 40; sourceSha.setAttribute('aria-label', 'Source commit SHA');
    const sourceLabel = control('Source revision', sourceSha);
    const previewRestoreButton = element('button', 'card-editor-restore-preview', 'Preview restore'); previewRestoreButton.type = 'button';
    const previewRestoreStatus = element('p', 'card-editor-restore-status'); previewRestoreStatus.setAttribute('role', 'status');
    const applyRestoreButton = element('button', 'card-editor-restore-apply', 'Restore this card'); applyRestoreButton.type = 'button'; applyRestoreButton.disabled = true;
    restorePanel.append(sourceLabel, previewRestoreButton, previewRestoreStatus, applyRestoreButton);
    form.append(restorePanel);
    let restorePreview = null;
    sourceSha.addEventListener('input', () => {
      restorePreview = null;
      applyRestoreButton.disabled = true;
      setStatus(previewRestoreStatus, 'Preview again after changing the source revision.');
    });
    previewRestoreButton.addEventListener('click', async () => {
      const source = sourceSha.value.trim().toLowerCase();
      if (!/^[a-f0-9]{40}$/.test(source)) {
        setStatus(previewRestoreStatus, 'Enter a full 40 character commit SHA.', 'error'); return;
      }
      applyRestoreButton.disabled = true;
      restorePreview = null;
      setStatus(previewRestoreStatus, 'Loading restore preview…');
      try {
        const query = new URLSearchParams({ baseSha: headSha, sourceSha: source, path: original.path });
        restorePreview = await request(`/api/admin/cards/revert-preview?${query}`);
        const fields = restorePreview.changed?.fields ?? [];
        const items = [
          `Current: ${restorePreview.currentCard?.name ?? 'card absent'}`,
          `At source: ${restorePreview.restoreCard?.name ?? 'card absent'}`,
          fields.length ? `Fields: ${fields.join(', ')}` : 'No metadata field changes',
          restorePreview.changed?.artwork ? 'Artwork differs' : 'Artwork matches',
          restorePreview.canRevert ? '' : (restorePreview.reason || 'This revision cannot be restored.'),
        ].filter(Boolean);
        setStatus(previewRestoreStatus, items.join('\n'), restorePreview.canRevert ? '' : 'warning');
        previewRestoreStatus.style.whiteSpace = 'pre-line';
        applyRestoreButton.disabled = !restorePreview.canRevert;
      } catch (error) {
        setStatus(previewRestoreStatus, error.message || 'Could not preview this revision.', 'error');
      }
    });
    applyRestoreButton.addEventListener('click', async () => {
      if (!restorePreview?.canRevert || restorePreview.baseSha !== headSha || restorePreview.path !== original.path) {
        setStatus(previewRestoreStatus, 'Refresh the preview before restoring.', 'error'); return;
      }
      if (dirty && !window.confirm('Discard the current card draft before restoring?')) return;
      const restoreName = restorePreview.restoreCard?.name;
      const changedFields = restorePreview.changed?.fields ?? [];
      const difference = [
        changedFields.length ? `Fields: ${changedFields.join(', ')}` : 'No metadata field changes',
        restorePreview.changed?.artwork ? 'Artwork changes' : 'Artwork matches',
      ].join('\n');
      const summary = restorePreview.restoreCard
        ? `Restore ${restoreName} and its artwork at ${original.path} from ${restorePreview.sourceSha}?\n${difference}`
        : `Remove ${original.name} and its artwork because it did not exist at ${restorePreview.sourceSha}?\n${difference}`;
      if (!window.confirm(`${summary}\n\nThis creates a new commit on the current branch.`)) return;
      applyRestoreButton.disabled = true;
      setStatus(previewRestoreStatus, 'Creating restore commit…');
      try {
        const result = await request('/api/admin/cards/revert', {
          method: 'POST',
          body: { operationId: operationId(), baseSha: headSha, sourceSha: restorePreview.sourceSha, path: original.path },
        });
        dirty = false;
        selectedPath = restorePreview.restoreCard ? original.path : '';
        await loadCatalogue({ preserveDraft: false });
        setStatus(status, result.status === 'saved-pending-sync' ? 'Restore saved to GitHub; refresh pending.' : 'Card restored from the selected revision.');
      } catch (error) {
        setStatus(previewRestoreStatus, `${error.message || 'Restore failed.'} Review the card and try again.`, 'error');
        applyRestoreButton.disabled = false;
      }
    });

    form.addEventListener('submit', event => {
      event.preventDefault(); saveCard(form, original);
    });
    editor.append(form);
  }

  function candidateMetadata(card, original) {
    const next = copy(metadata);
    const index = original ? next.cards.findIndex(item => item.path === original.path) : -1;
    if (original && index < 0) throw new Error('This card is no longer in the loaded catalogue. Refresh and try again.');
    if (original) next.cards[index] = card;
    else next.cards.push(card);
    return next;
  }

  async function sha256(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function saveCard(form, original) {
    const formStatus = form.querySelector('.card-editor-form-status');
    const card = readCardForm(form, original);
    const move = original && original.path !== card.path ? { from: original.path, to: card.path } : null;
    const nextMetadata = candidateMetadata(card, original);
    const existingPaths = cards().map(item => item.path).filter(path => path !== original?.path);
    const pathErrors = validateCardPath(card.path, existingPaths);
    const catalogErrors = validateCardCatalog(nextMetadata);
    const changes = { 'metadata.json': JSON.stringify(nextMetadata, null, 2) };
    if (move) changes[move.from] = null;
    if (move && !pickedImage) {
      setStatus(formStatus, 'Choose replacement art when changing the repository path.', 'error'); return;
    }
    if (!original && !pickedImage) {
      setStatus(formStatus, 'Choose a PNG file for the new card.', 'error'); return;
    }
    const changeErrors = validateCardChanges(metadata, changes);
    const errors = [...pathErrors, ...catalogErrors, ...changeErrors];
    if (errors.length) { setStatus(formStatus, errors[0], 'error'); return; }
    if (pickedImage && !uploadImage) { setStatus(formStatus, 'Image upload is unavailable in this view.', 'error'); return; }
    const duplicateName = cards().some(item => item.path !== original?.path && item.name?.toLocaleLowerCase() === card.name.toLocaleLowerCase());
    const changed = original ? CARD_FIELDS.filter(field => JSON.stringify(original[field] ?? null) !== JSON.stringify(card[field] ?? null)) : CARD_FIELDS;
    const summary = [
      `${draftKind === 'add' ? 'Add' : 'Update'} ${card.name || 'unnamed card'}`,
      changed.length ? `Fields: ${changed.join(', ')}` : 'Metadata unchanged',
      move ? `Move artwork from ${move.from} to ${move.to}` : '',
      pickedImage ? `Replace artwork at ${card.path}` : '',
      duplicateName ? 'Another card has this name; existing name links may be ambiguous.' : '',
    ].filter(Boolean).join('\n');
    if (!window.confirm(`${summary}\n\nSave one catalogue commit?`)) return;

    const op = operationId();
    const fileChanges = [{ path: 'metadata.json', content: JSON.stringify(nextMetadata, null, 2) }];
    const imageRefs = [];
    if (move) fileChanges.push({ path: move.from, content: null });
    if (pickedImage) {
      try {
        const hash = await sha256(pickedImage.bytes);
        await uploadImage({ operationId: op, path: card.path, bytes: pickedImage.bytes, sha256: hash, baseSha: headSha, file: pickedImage.file });
        imageRefs.push({ path: card.path, sha256: hash });
      } catch (error) {
        setStatus(formStatus, error.message || 'Artwork upload failed. Your draft is still here.', 'error'); return;
      }
    }
    const subject = draftKind === 'add' ? `Add ${card.name || 'card'}` : `Update ${card.name || 'card'}`;
    save.disabled = true;
    setStatus(formStatus, 'Saving catalogue commit…');
    try {
      const result = await request('/api/admin/cards/commit', {
        method: 'POST', body: { operationId: op, baseSha: headSha, message: subject.slice(0, 120), changes: fileChanges, images: imageRefs, move },
      });
      if (result.status === 'saved-pending-sync') setStatus(formStatus, 'Saved to GitHub, refresh pending.', 'warning');
      else setStatus(formStatus, 'Saved. Refreshing catalogue…');
      dirty = false;
      selectedPath = card.path;
      draftKind = 'edit';
      await loadCatalogue({ preserveDraft: false });
      const saved = cards().find(item => item.path === selectedPath);
      if (saved) renderForm(copy(saved)); else clearEditor();
    } catch (error) {
      if (error.status === 409 || error.currentSha) {
        setStatus(formStatus, 'The catalogue changed on the server. Your draft is preserved; refresh to review the new version before saving.', 'conflict');
        refresh.dataset.serverHead = error.currentSha ?? error.data?.currentSha ?? '';
      } else setStatus(formStatus, `${error.message || 'Save failed.'} Your draft is still here.`, 'error');
      save.disabled = false;
    }
  }

  async function removeCard(original) {
    const next = copy(metadata);
    next.cards = next.cards.filter(card => card.path !== original.path);
    const errors = validateCardCatalog(next);
    if (errors.length) { setStatus(status, errors[0], 'error'); return; }
    const changes = { 'metadata.json': JSON.stringify(next, null, 2), [original.path]: null };
    const changeErrors = validateCardChanges(metadata, changes);
    if (changeErrors.length) { setStatus(status, changeErrors[0], 'error'); return; }
    const operation = operationId();
    try {
      const result = await request('/api/admin/cards/commit', {
        method: 'POST', body: {
          operationId: operation, baseSha: headSha, message: `Remove ${original.name || 'card'}`.slice(0, 120),
          changes: [{ path: 'metadata.json', content: JSON.stringify(next, null, 2) }, { path: original.path, content: null }], images: [],
        },
      });
      setStatus(status, result.status === 'saved-pending-sync' ? 'Removed; refresh pending.' : 'Card removed.');
      dirty = false; selectedPath = ''; clearEditor(); await loadCatalogue({ preserveDraft: false });
    } catch (error) {
      setStatus(status, error.status === 409 ? 'The catalogue changed on the server. Refresh and review before removing this card.' : error.message, 'error');
    }
  }

  async function loadCatalogue({ preserveDraft = true } = {}) {
    if (dirty && preserveDraft && !window.confirm('Refresh the catalogue and discard this unsaved card draft?')) return;
    try {
      setStatus(status, 'Loading catalogue…');
      const result = await request('/api/admin/cards');
      if (!result?.metadata || !Array.isArray(result.metadata.cards) || !/^[a-f0-9]{40}$/.test(result.headSha ?? '')) {
        throw new Error('The card catalogue response is incomplete.');
      }
      metadata = result.metadata;
      headSha = result.headSha;
      publishedDeckReferences = result.publishedDeckReferences ?? {};
      publishedDeckReferencesComplete = result.publishedDeckReferencesComplete !== false;
      dirty = false;
      setStatus(status, `${cards().length} cards · ${headSha.slice(0, 7)}`);
      renderList();
      if (selectedPath) {
        const selected = cards().find(card => card.path === selectedPath);
        if (selected) renderForm(copy(selected));
        else { selectedPath = ''; clearEditor(); setStatus(status, 'The selected card was removed from the current catalogue.', 'warning'); }
      } else clearEditor();
    } catch (error) {
      setStatus(status, error.message || 'Could not load the card catalogue.', 'error');
    }
  }

  add.addEventListener('click', () => {
    if (!metadata) return;
    if (dirty && !window.confirm('Discard the unsaved card edits?')) return;
    draftKind = 'add'; selectedPath = ''; dirty = false;
    const card = defaultCard();
    card.path = 'Blood/New Card.png';
    renderForm(card); dirty = true;
  });
  refresh.addEventListener('click', () => loadCatalogue({ preserveDraft: true }));
  search.addEventListener('input', renderList);
  deckFilter.addEventListener('change', renderList);
  if (!canEdit()) {
    add.disabled = true;
    refresh.disabled = true;
    bulkToggle.disabled = true;
    setStatus(status, 'Admin access is required to edit cards.', 'error');
    return { refresh: loadCatalogue, destroy: () => root.replaceChildren() };
  }
  if (!uploadImage) setStatus(status, 'Image upload is not connected. Metadata editing remains available.');
  loadCatalogue({ preserveDraft: false });

  return {
    refresh: () => loadCatalogue({ preserveDraft: true }),
    destroy() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      root.replaceChildren();
    },
  };
}
