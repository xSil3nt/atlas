import './card-editor.css';
import { RESOURCES } from './catalog.js';
import { el, makeOperationKey, tokenIcon } from './dom.js';
import { atlasAccount, accountRequest } from './account-menu.js';
import { isCatalogSha, pinnedCardUrl, repoUrl } from './cards-source.js';
import { findDuplicateCardNames, inspectPng, validateCardCatalog, validateCardChanges, validateCardPath } from './card-editor-validation.js';
import { starterDecksUsingPath } from './starter-decks.js';
import { confirmDialog } from './ui-dialogs.js';

const CARD_FIELDS = ['name', 'id', 'deck', 'group', 'type', 'rarity', 'resources', 'cost', 'subtypes', 'keywords', 'abilityText', 'might', 'vigor', 'artist', 'path'];
const EDITABLE_TEXT = ['name', 'id', 'group', 'type', 'rarity', 'artist'];
const MAX_ART_BYTES = 1024 * 1024;
const TAG_TO_RESOURCE = { blood: 'Blood', heart: 'Heart', brain: 'Brain', soul: 'Soul', eye: 'Eye' };

const element = (tag, className, text) => el(tag, { className, text });

function control(labelText, input, prefixIcon = null) {
  const wrapper = element('label', 'card-editor-field');
  const head = element('span', prefixIcon ? 'card-editor-cost-label' : '');
  if (prefixIcon) head.append(prefixIcon);
  head.append(document.createTextNode(labelText));
  wrapper.append(head, input);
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
  const card = {
    ...copy(original ?? {}),
    ...Object.fromEntries(EDITABLE_TEXT.map(key => [
      key,
      key === 'id' ? form.elements.namedItem(key).value : form.elements.namedItem(key).value.trim(),
    ])),
  };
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

function renderAbilityNodes(target, text) {
  target.replaceChildren();
  const str = String(text ?? '');
  const regex = /<(blood|heart|brain|soul|eye)>/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(str))) {
    if (match.index > lastIndex) target.append(document.createTextNode(str.slice(lastIndex, match.index)));
    target.append(tokenIcon(TAG_TO_RESOURCE[match[1]]));
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < str.length) target.append(document.createTextNode(str.slice(lastIndex)));
}

export function mountCardEditor({
  root = document.getElementById('admin-card-editor'),
  request = accountRequest,
  uploadImage = ({ operationId: id, path, bytes, sha256: hash, baseSha }) => request('/api/admin/cards/image', {
    method: 'POST', body: new Blob([bytes], { type: 'image/png' }), headers: {
      'Content-Type': 'image/png', 'X-Atlas-Operation': id, 'X-Atlas-Path': path, 'X-Atlas-SHA256': hash,
      'X-Atlas-Base-SHA': baseSha,
    },
  }),
  canEdit = () => atlasAccount()?.role === 'Admin' || atlasAccount()?.role === 'admin',
} = {}) {
  if (!root) throw new Error('Card editor needs a mount element.');
  let metadata = null;
  let headSha = '';
  const cardImageUrl = path => (path ? (headSha ? pinnedCardUrl(headSha, path) : repoUrl(path)) : '');
  let deckReferences = {};
  let deckReferencesComplete = true;
  let selectedPath = '';
  let draftKind = 'edit';
  let pickedImage = null;
  let previewUrl = '';
  let dirty = false;
  let bulkMode = false;
  let bulkFiles = [];
  let bulkPlan = [];
  const bulkSelected = new Set();
  const organFilter = new Set();

  root.replaceChildren();
  root.classList.add('atlas-panel', 'card-editor');

  const header = element('header', 'card-editor-header');
  const titleGroup = element('div', 'card-editor-title-group');
  const heading = element('h1', '', 'Card editor');
  const status = element('p', 'card-editor-status');
  status.setAttribute('role', 'status');
  titleGroup.append(heading, status);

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
  const organBar = element('div', 'card-editor-organ-bar');
  organBar.setAttribute('role', 'group');
  organBar.setAttribute('aria-label', 'Filter by organ');
  for (const organ of RESOURCES) {
    const btn = element('button', 'atlas-chip card-editor-organ-filter');
    btn.type = 'button';
    btn.title = organ;
    btn.setAttribute('aria-label', `Filter ${organ}`);
    btn.setAttribute('aria-pressed', 'false');
    btn.append(tokenIcon(organ, ''));
    btn.addEventListener('click', () => {
      if (organFilter.has(organ)) organFilter.delete(organ);
      else organFilter.add(organ);
      btn.setAttribute('aria-pressed', String(organFilter.has(organ)));
      renderList();
    });
    organBar.append(btn);
  }

  const refresh = element('button', 'card-editor-refresh atlas-ghost', 'Refresh catalog'); refresh.type = 'button';
  const bulkToggle = element('button', 'card-editor-bulk-toggle atlas-ghost', 'Bulk replace art'); bulkToggle.type = 'button';
  const add = element('button', 'card-editor-add atlas-primary', '+ Add card'); add.type = 'button';
  const headerActions = element('div', 'card-editor-header-actions');
  headerActions.append(refresh, bulkToggle, add);
  header.append(titleGroup, headerActions);
  toolbar.append(search, deckFilter, organBar);

  const layout = element('div', 'card-editor-layout');
  const results = element('section', 'card-editor-results');
  results.setAttribute('aria-label', 'Cards');
  const count = element('p', 'card-editor-count');
  const list = element('div', 'card-editor-list');
  list.setAttribute('role', 'list');

  const bulkPanel = element('section', 'card-editor-bulk');
  bulkPanel.hidden = true;
  bulkPanel.setAttribute('aria-label', 'Bulk artwork replacement');
  bulkPanel.append(element('h2', 'card-editor-section-title', 'Bulk replace artwork'));
  bulkPanel.append(element('p', 'card-editor-bulk-hint', 'Select cards and choose matching PNGs.'));
  const bulkFilesInput = document.createElement('input');
  bulkFilesInput.type = 'file'; bulkFilesInput.accept = 'image/png,.png'; bulkFilesInput.multiple = true;
  bulkFilesInput.setAttribute('aria-label', 'Choose multiple replacement PNG files');
  const bulkPlanList = element('ul', 'card-editor-bulk-plan');
  const bulkStatus = element('p', 'card-editor-bulk-status'); bulkStatus.setAttribute('role', 'status');
  const bulkCommit = element('button', 'card-editor-bulk-commit atlas-primary', 'Review and replace'); bulkCommit.type = 'button'; bulkCommit.disabled = true;
  const bulkCancel = element('button', 'card-editor-bulk-cancel atlas-ghost', 'Cancel'); bulkCancel.type = 'button';
  const bulkActions = element('div', 'card-editor-actions atlas-actions'); bulkActions.append(bulkCommit, bulkCancel);
  bulkPanel.append(bulkFilesInput, bulkPlanList, bulkStatus, bulkActions);

  const browseHeading = element('h2', 'card-editor-browse-heading', 'Catalog');
  results.append(browseHeading, toolbar, count, list);

  const editor = element('section', 'card-editor-workspace');
  editor.setAttribute('aria-label', 'Selected card');
  editor.tabIndex = -1;
  clearEditor();
  layout.append(results, editor);
  root.append(header, layout);

  function cards() { return Array.isArray(metadata?.cards) ? metadata.cards : []; }

  function renderList() {
    if (!metadata) return;
    const query = search.value.trim().toLocaleLowerCase();
    const matching = cards().filter(card => {
      const textMatch = !query || [card.name, card.id, card.group, card.type, card.artist, card.abilityText, ...(card.keywords ?? []), ...(card.subtypes ?? [])]
        .filter(Boolean).join(' ').toLocaleLowerCase().includes(query);
      const cardRes = card.resources?.length ? card.resources : (card.group ? [card.group] : []);
      const organMatch = !organFilter.size || [...organFilter].some(r => cardRes.includes(r));
      return textMatch && organMatch && (!deckFilter.value || card.deck === deckFilter.value);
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
      const caption = element('span', 'card-editor-caption');
      caption.append(element('span', 'card-editor-caption-name', card.name || 'Unnamed card'));
      caption.append(element('span', 'card-editor-caption-meta', [card.id ? `#${card.id}` : '', card.group || card.deck || ''].filter(Boolean).join(' · ')));
      select.append(image, caption);
      select.setAttribute('aria-label', cardCaption(card));
      select.addEventListener('click', () => selectCard(card.path));
      row.append(select);
      list.append(row);
    }
    if (!matching.length) list.append(element('p', 'card-editor-no-results', query ? 'No matching cards.' : 'No cards match these filters.'));
    bulkToggle.textContent = bulkMode ? `Bulk replace (${bulkSelected.size})` : 'Bulk replace art';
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
    if (exactlyMapped) setStatus(bulkStatus, `${bulkPlan.length} ready.`);
    else setStatus(bulkStatus, 'Assign a unique path to each file.');
  }

  async function previewBulkReplacement() {
    resetBulkPlan();
    const selectedCards = cards().filter(card => bulkSelected.has(card.path));
    if (!selectedCards.length) return setStatus(bulkStatus, 'Select at least one card.');
    if (selectedCards.length > 20) return setStatus(bulkStatus, 'Maximum 20 images at once.', 'error');
    if (bulkFiles.length !== selectedCards.length) return setStatus(bulkStatus, `Pick ${selectedCards.length} PNG${selectedCards.length === 1 ? '' : 's'} to match the selection.`, 'error');

    const planned = [];
    for (const file of bulkFiles) {
      const relative = (file.webkitRelativePath || '').replaceAll('\\', '/');
      const pathMatches = relative ? selectedCards.filter(card => relative === card.path || relative.endsWith(`/${card.path}`)) : [];
      const matches = pathMatches.length ? pathMatches : selectedCards.filter(card => card.path.split('/').at(-1) === file.name);
      if (!matches.length) return setStatus(bulkStatus, `No selected card matches "${file.name}".`, 'error');
      if (file.size > MAX_ART_BYTES) return setStatus(bulkStatus, `${file.name} exceeds the 1 MB image limit.`, 'error');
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
      row.append(element('span', '', `${item.file.name} · ${item.dimensions.width}×${item.dimensions.height}`));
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
      const discardOk = await confirmDialog({
        title: 'Discard unsaved changes',
        message: 'Discard unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!discardOk) return;
      dirty = false; selectedPath = ''; clearEditor(); renderList();
    }
    const summaryList = bulkPlan.map(item => `${item.card.name} (${item.card.path})`);
    const confirmed = await confirmDialog({
      title: 'Replace artwork',
      message: `Replace artwork for ${bulkPlan.length} card${bulkPlan.length === 1 ? '' : 's'}?`,
      details: summaryList,
      confirmLabel: 'Replace',
    });
    if (!confirmed) return;

    const op = makeOperationKey('card');
    bulkCommit.disabled = true;
    setStatus(bulkStatus, 'Uploading…');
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
      setStatus(status, result.status === 'saved-pending-sync' ? 'Saved. Catalog refresh pending.' : 'Artwork saved.');
      dirty = false;
      bulkSelected.clear(); bulkFiles = []; bulkPlan = []; bulkFilesInput.value = '';
      bulkMode = false; bulkPanel.hidden = true;
      clearEditor();
      renderList();
      await loadCatalog({ preserveDraft: false });
    } catch (error) {
      setStatus(bulkStatus, error.message || 'Bulk replacement failed.', 'error');
      bulkCommit.disabled = false;
    }
  }

  function showBulkReplace() {
    selectedPath = '';
    layout.classList.add('is-editing');
    editor.replaceChildren(bulkPanel);
    bulkPanel.hidden = false;
  }

  bulkToggle.addEventListener('click', async () => {
    if (!bulkMode && dirty) {
      const discardOk = await confirmDialog({
        title: 'Discard unsaved changes',
        message: 'Discard unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!discardOk) return;
      dirty = false; selectedPath = '';
    }
    bulkMode = !bulkMode;
    if (bulkMode) {
      showBulkReplace();
      resetBulkPlan();
    } else {
      bulkPanel.hidden = true;
      bulkSelected.clear(); bulkFiles = []; bulkFilesInput.value = '';
      resetBulkPlan();
      clearEditor();
    }
    renderList();
  });
  bulkFilesInput.addEventListener('change', async () => {
    bulkFiles = [...(bulkFilesInput.files ?? [])];
    await previewBulkReplacement();
  });
  bulkCommit.addEventListener('click', commitBulkReplacement);
  bulkCancel.addEventListener('click', () => {
    bulkMode = false; bulkPanel.hidden = true; bulkSelected.clear(); bulkFiles = []; bulkFilesInput.value = '';
    resetBulkPlan(); clearEditor(); renderList();
  });

  function clearEditor() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    pickedImage = null;
    layout.classList.remove('is-editing');
    editor.replaceChildren(element('p', 'card-editor-empty', 'Select a card.'));
  }

  async function selectCard(path) {
    if (bulkMode) {
      bulkMode = false; bulkPanel.hidden = true; bulkSelected.clear();
    }
    if (selectedPath === path && editor.querySelector('form')) {
      showEditor();
      return;
    }
    if (dirty) {
      const ok = await confirmDialog({
        title: 'Discard unsaved changes',
        message: 'Discard unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!ok) return;
    }
    const card = cards().find(item => item.path === path);
    if (!card) return;
    selectedPath = path;
    draftKind = 'edit';
    dirty = false;
    renderList();
    renderForm(copy(card));
    showEditor();
  }

  function showEditor() {
    layout.classList.add('is-editing');
    editor.focus({ preventScroll: true });
  }

  function renderForm(draft) {
    const existing = draftKind === 'edit' ? draft : null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    pickedImage = null;
    let pathManuallyEdited = draftKind !== 'add';
    editor.replaceChildren();

    const identity = element('header', 'card-editor-identity');
    const identityTitle = element('h2', 'card-editor-card-name', draft.name || (draftKind === 'add' ? 'New card' : 'Unnamed card'));
    const identityMeta = element('p', 'card-editor-card-meta', [draft.id ? `#${draft.id}` : '', draft.group || '', draft.type || ''].filter(Boolean).join(' · '));
    const back = element('button', 'card-editor-back atlas-ghost', '← Back to catalog');
    back.type = 'button';
    back.addEventListener('click', () => {
      layout.classList.remove('is-editing');
      (list.querySelector('[aria-pressed="true"]') ?? search).focus();
    });
    identity.append(back, identityTitle, identityMeta);

    const form = element('form', 'card-editor-form');
    form.noValidate = true;

    const mainCol = element('div', 'card-editor-main-col');
    const sideCol = element('div', 'card-editor-side-col');

    const art = element('img', 'card-editor-art'); art.alt = 'Card artwork preview';
    art.onerror = () => { art.hidden = true; };
    if (existing?.path) art.src = cardImageUrl(existing.path);
    else art.hidden = true;
    const artPicker = document.createElement('input');
    artPicker.type = 'file';
    artPicker.accept = 'image/png,.png';
    artPicker.name = 'art';
    artPicker.className = 'sr-only';
    artPicker.setAttribute('aria-label', 'Replace card art with PNG');
    const artFilename = element('span', 'card-editor-art-filename');

    const dropzone = element('label', 'card-editor-dropzone');
    const pickBtn = element('span', 'card-editor-dropzone-btn', 'Choose PNG');
    const dropCopy = element('span', 'card-editor-dropzone-copy', 'Drop PNG here (max 1 MB)');
    dropzone.append(art, pickBtn, dropCopy, artFilename, artPicker);

    const artwork = element('section', 'card-editor-artwork');
    artwork.setAttribute('aria-label', 'Artwork');
    const artHeader = element('div', 'card-editor-art-header');
    artHeader.append(element('h3', '', 'Artwork'));
    artwork.append(artHeader, dropzone);

    const previewBox = element('section', 'card-editor-preview-box');
    previewBox.setAttribute('aria-label', 'Card preview');
    const previewHeading = element('h3', '', 'Card preview');
    const previewName = element('div', 'card-editor-preview-name');
    const previewType = element('div', 'card-editor-preview-type');
    const previewCost = element('div', 'card-editor-preview-cost');
    const previewStats = element('div', 'card-editor-preview-stats');
    const previewAbility = element('div', 'card-editor-preview-ability');
    previewBox.append(previewHeading, previewName, previewType, previewCost, previewStats, previewAbility);

    sideCol.append(artwork, previewBox);

    const details = element('section', 'card-editor-details');
    const metadataHeading = element('h2', 'card-editor-section-title card-editor-metadata-heading', 'Card details');
    details.append(metadataHeading);
    const fields = element('div', 'card-editor-fields');
    details.append(fields);

    for (const key of EDITABLE_TEXT) {
      const input = makeField(fields, key === 'id' ? 'Printed ID' : key[0].toUpperCase() + key.slice(1), key, draft[key]);
      if (['group', 'type', 'rarity', 'artist'].includes(key)) {
        const suggestions = element('datalist');
        suggestions.id = `card-editor-${key}-suggestions`;
        const values = new Set(cards().map(card => card[key]).filter(value => typeof value === 'string' && value.trim()));
        if (draft[key]) values.add(draft[key]);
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
    const pathInput = makeField(fields, 'Repository path', 'path', draft.path);
    pathInput.addEventListener('input', () => { pathManuallyEdited = true; });
    for (const key of ['subtypes', 'keywords']) makeField(fields, key === 'subtypes' ? 'Subtypes' : 'Keywords', key, (draft[key] ?? []).join(', '));

    const resourceGroup = element('fieldset', 'card-editor-resources');
    resourceGroup.append(element('legend', '', 'Resources'));
    for (const resource of RESOURCES) {
      const input = document.createElement('input'); input.type = 'checkbox'; input.name = 'resources'; input.value = resource;
      const checkLabel = element('label', 'card-editor-check');
      checkLabel.append(input, tokenIcon(resource, ''), document.createTextNode(resource));
      resourceGroup.append(checkLabel);
    }

    const gameplay = element('section', 'card-editor-gameplay');
    gameplay.append(element('h3', '', 'Gameplay'), resourceGroup);

    const costs = element('fieldset', 'card-editor-costs');
    costs.append(element('legend', '', 'Cost'));
    for (const resource of RESOURCES) {
      const input = document.createElement('input'); input.type = 'number'; input.min = '0'; input.step = '1'; input.name = `cost-${resource}`; input.setAttribute('aria-label', `${resource} cost`);
      costs.append(control(resource, input, tokenIcon(resource, '')));
    }
    gameplay.append(costs);

    const ability = document.createElement('textarea'); ability.name = 'abilityText'; ability.rows = 6; ability.setAttribute('aria-label', 'Ability text'); ability.value = draft.abilityText ?? '';
    const abilityToolbar = element('div', 'card-editor-ability-toolbar');
    abilityToolbar.append(element('small', '', 'Insert:'));
    for (const organ of RESOURCES) {
      const ins = element('button', 'atlas-chip card-editor-organ-insert');
      ins.type = 'button';
      ins.append(tokenIcon(organ, ''), document.createTextNode(organ));
      ins.addEventListener('click', () => {
        const tag = `<${organ.toLowerCase()}>`;
        const start = ability.selectionStart ?? ability.value.length;
        const end = ability.selectionEnd ?? ability.value.length;
        ability.value = ability.value.slice(0, start) + tag + ability.value.slice(end);
        ability.focus();
        ability.setSelectionRange(start + tag.length, start + tag.length);
        ability.dispatchEvent(new Event('input', { bubbles: true }));
      });
      abilityToolbar.append(ins);
    }
    const abilityWrapper = control('Ability text', ability);
    abilityWrapper.insertBefore(abilityToolbar, ability);
    gameplay.append(abilityWrapper);

    const stats = element('div', 'card-editor-stats');
    for (const key of ['might', 'vigor']) {
      const input = document.createElement('input'); input.type = 'number'; input.step = '1'; input.name = key; input.setAttribute('aria-label', key[0].toUpperCase() + key.slice(1));
      stats.append(control(key[0].toUpperCase() + key.slice(1), input));
    }
    gameplay.append(stats);

    mainCol.append(details, gameplay);
    form.append(mainCol, sideCol);
    fillForm(form, draft);

    const updateCardPreview = () => {
      const current = readCardForm(form, draft);
      previewName.textContent = current.name || 'Unnamed card';
      const typeParts = [current.type, current.subtypes?.length ? `| ${current.subtypes.join(' ')}` : ''].filter(Boolean).join(' ');
      previewType.textContent = typeParts || 'Card type';
      previewCost.replaceChildren();
      if (current.deck !== 'corpse') {
        for (const r of RESOURCES) {
          if (current.cost?.[r]) {
            const pip = element('span', 'cost-pip');
            pip.append(tokenIcon(r), document.createTextNode(String(current.cost[r])));
            previewCost.append(pip);
          }
        }
      }
      previewCost.hidden = !previewCost.childElementCount;
      previewStats.replaceChildren();
      if (current.might != null || current.vigor != null) {
        previewStats.textContent = `Might: ${current.might ?? '-'} · Vigor: ${current.vigor ?? '-'}`;
      }
      previewStats.hidden = !previewStats.textContent;
      renderAbilityNodes(previewAbility, current.abilityText);
      previewAbility.hidden = !current.abilityText;
    };
    updateCardPreview();

    const liveNotice = element('p', 'card-editor-form-status', draftKind === 'add' ? 'New card · not saved' : 'No unsaved changes');
    liveNotice.setAttribute('role', 'status');

    async function handleImageFile(file) {
      pickedImage = null;
      artFilename.textContent = '';
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = '';
      if (!file) {
        if (existing?.path) { art.hidden = false; art.src = cardImageUrl(existing.path); }
        else { art.hidden = true; art.removeAttribute('src'); }
        return;
      }
      if (file.size > MAX_ART_BYTES) {
        artPicker.value = ''; setStatus(liveNotice, 'PNG must be 1 MB or smaller.', 'error'); return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const dims = inspectPng(bytes);
        pickedImage = { file, bytes };
        previewUrl = URL.createObjectURL(file);
        art.hidden = false;
        art.src = previewUrl;
        artFilename.textContent = `${file.name} · ${dims.width}×${dims.height} (${Math.round(file.size / 1024)} KB)`;
        setStatus(liveNotice, `Unsaved artwork · ${file.name}`, 'dirty');
        dirty = true;
      } catch (error) {
        artPicker.value = ''; setStatus(liveNotice, error.message || 'This file is not a valid PNG.', 'error');
      }
    }

    artPicker.addEventListener('change', () => handleImageFile(artPicker.files?.[0]));
    dropzone.addEventListener('dragenter', e => { e.preventDefault(); dropzone.classList.add('is-dragover'); });
    dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('is-dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', e => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleImageFile(file);
    });

    const onFormChange = event => {
      if (event.target === artPicker || event.target.closest('.card-editor-restore')) return;
      dirty = true;
      setStatus(liveNotice, 'Unsaved changes', 'dirty');
      if (draftKind === 'add' && !pathManuallyEdited && (event.target === form.elements.name || event.target === form.elements.group)) {
        const grp = form.elements.group.value.trim() || 'Blood';
        const nm = form.elements.name.value.trim().replace(/[\\/:*?"<>|]/g, '') || 'New Card';
        form.elements.path.value = `${grp}/${nm}.png`;
      }
      identityTitle.textContent = form.elements.name.value.trim() || (draftKind === 'add' ? 'New card' : 'Unnamed card');
      identityMeta.textContent = [form.elements.id.value ? `#${form.elements.id.value}` : '', form.elements.group.value.trim(), form.elements.type.value.trim()].filter(Boolean).join(' · ');
      updateCardPreview();
    };
    form.addEventListener('input', onFormChange);
    form.addEventListener('change', onFormChange);

    const actions = element('div', 'card-editor-actions atlas-actions');
    const save = element('button', 'card-editor-save atlas-primary', 'Review and save'); save.type = 'submit';
    actions.append(save);
    let removeButton = null;
    if (draftKind === 'edit') {
      const duplicate = element('button', 'card-editor-duplicate atlas-ghost', 'Duplicate'); duplicate.type = 'button';
      removeButton = element('button', 'card-editor-remove atlas-danger-ghost', 'Remove'); removeButton.type = 'button';
      duplicate.addEventListener('click', () => {
        const candidate = readCardForm(form, draft);
        const pathValue = candidate.path;
        draftKind = 'add'; selectedPath = '';
        candidate.name = `${candidate.name} Copy`;
        candidate.path = pathValue.replace(/\.png$/i, ' Copy.png');
        renderForm(candidate); dirty = true;
      });
      removeButton.addEventListener('click', async () => {
        const references = deckReferences[existing.path] ?? [];
        const deckNames = references.map(d => d.name || 'Untitled deck');
        const starters = starterDecksUsingPath(existing.path);
        const warnings = [];
        if (starters.length) warnings.push(`Used in starter decks: ${starters.join(', ')}.`);
        if (!deckReferencesComplete) warnings.push('Reference check was capped; affected deck list may be incomplete.');
        const ok = await confirmDialog({
          title: `Remove ${existing.name || 'this card'}`,
          message: `Remove ${existing.path} from the catalog?`,
          details: deckNames.length ? [`Used in ${deckNames.length} saved ${deckNames.length === 1 ? 'deck' : 'decks'}:`, ...deckNames] : null,
          warning: warnings.join(' '),
          confirmLabel: 'Remove card',
          danger: true,
        });
        if (ok) removeCard(existing);
      });
      actions.append(duplicate);
    }
    const cancel = element('button', 'card-editor-cancel atlas-ghost', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', async () => {
      if (dirty) {
        const ok = await confirmDialog({
          title: 'Discard unsaved changes',
          message: 'Discard unsaved changes?',
          confirmLabel: 'Discard',
          danger: true,
        });
        if (!ok) return;
      }
      dirty = false; selectedPath = ''; clearEditor(); renderList();
    });
    actions.append(cancel);

    const stickyFooter = element('div', 'card-editor-sticky-footer');
    stickyFooter.append(liveNotice, actions);
    form.append(stickyFooter);

    if (removeButton) {
      const destructiveActions = element('div', 'card-editor-destructive-actions');
      destructiveActions.setAttribute('aria-label', 'Remove card');
      destructiveActions.append(removeButton);
      form.append(destructiveActions);
    }

    const restorePanel = element('details', 'card-editor-restore');
    restorePanel.append(element('summary', '', 'Restore from revision'));
    restorePanel.hidden = draftKind !== 'edit';
    const sourceSha = textInput('', 'sourceSha');
    sourceSha.autocomplete = 'off'; sourceSha.spellcheck = false; sourceSha.placeholder = '40-character commit SHA';
    sourceSha.maxLength = 40; sourceSha.setAttribute('aria-label', 'Source commit SHA');
    const sourceLabel = control('Source revision', sourceSha);
    const previewRestoreButton = element('button', 'card-editor-restore-preview', 'Preview restore'); previewRestoreButton.type = 'button';
    const previewRestoreStatus = element('p', 'card-editor-restore-status'); previewRestoreStatus.setAttribute('role', 'status');
    const applyRestoreButton = element('button', 'card-editor-restore-apply atlas-primary', 'Restore this card'); applyRestoreButton.type = 'button'; applyRestoreButton.disabled = true;
    restorePanel.append(sourceLabel, element('div', 'atlas-actions', ''), previewRestoreStatus);
    restorePanel.querySelector('.atlas-actions').append(previewRestoreButton, applyRestoreButton);
    form.append(restorePanel);

    let restorePreview = null;
    sourceSha.addEventListener('input', () => {
      restorePreview = null;
      applyRestoreButton.disabled = true;
      setStatus(previewRestoreStatus, '');
    });
    previewRestoreButton.addEventListener('click', async () => {
      const source = sourceSha.value.trim().toLowerCase();
      if (!isCatalogSha(source)) {
        setStatus(previewRestoreStatus, 'Enter a full 40-character commit SHA.', 'error'); return;
      }
      applyRestoreButton.disabled = true;
      restorePreview = null;
      setStatus(previewRestoreStatus, 'Loading restore preview…');
      try {
        const query = new URLSearchParams({ baseSha: headSha, sourceSha: source, path: existing.path });
        restorePreview = await request(`/api/admin/cards/revert-preview?${query}`);
        const fieldsChanged = restorePreview.changed?.fields ?? [];
        const items = [
          `Current: ${restorePreview.currentCard?.name ?? 'card absent'}`,
          `At source: ${restorePreview.restoreCard?.name ?? 'card absent'}`,
          fieldsChanged.length ? `Fields: ${fieldsChanged.join(', ')}` : 'No metadata field changes',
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
      if (!restorePreview?.canRevert || restorePreview.baseSha !== headSha || restorePreview.path !== existing?.path) {
        setStatus(previewRestoreStatus, 'Refresh the preview before restoring.', 'error'); return;
      }
      if (dirty) {
        const discardOk = await confirmDialog({
          title: 'Discard unsaved changes',
          message: 'Discard unsaved changes?',
          confirmLabel: 'Discard and restore',
          danger: true,
        });
        if (!discardOk) return;
      }
      const restoreName = restorePreview.restoreCard?.name;
      const changedFields = restorePreview.changed?.fields ?? [];
      const diffDetails = [
        changedFields.length ? `Fields: ${changedFields.join(', ')}` : 'No metadata field changes',
        restorePreview.changed?.artwork ? 'Artwork changes' : 'Artwork matches',
      ];
      const confirmMsg = restorePreview.restoreCard
        ? `Restore ${restoreName} and its artwork at ${existing.path} from ${restorePreview.sourceSha}?`
        : `Remove ${existing.name} and its artwork because it did not exist at ${restorePreview.sourceSha}?`;
      const ok = await confirmDialog({
        title: 'Restore card',
        message: confirmMsg,
        details: diffDetails,
        confirmLabel: 'Restore',
      });
      if (!ok) return;

      applyRestoreButton.disabled = true;
      setStatus(previewRestoreStatus, 'Restoring…');
      try {
        const result = await request('/api/admin/cards/revert', {
          method: 'POST',
          body: { operationId: makeOperationKey('card'), baseSha: headSha, sourceSha: restorePreview.sourceSha, path: existing.path },
        });
        dirty = false;
        selectedPath = restorePreview.restoreCard ? existing.path : '';
        await loadCatalog({ preserveDraft: false });
        setStatus(status, result.status === 'saved-pending-sync' ? 'Saved. Catalog refresh pending.' : 'Card restored.');
      } catch (error) {
        setStatus(previewRestoreStatus, error.message || 'Restore failed.', 'error');
        applyRestoreButton.disabled = false;
      }
    });

    form.addEventListener('submit', event => {
      event.preventDefault(); saveCard(form, existing, draft);
    });
    editor.append(identity, form);
  }

  function candidateMetadata(card, existing) {
    const next = copy(metadata);
    const index = existing ? next.cards.findIndex(item => item.path === existing.path) : -1;
    if (existing && index < 0) throw new Error('Card no longer in catalog. Refresh and try again.');
    if (existing) next.cards[index] = card;
    else next.cards.push(card);
    return next;
  }

  async function sha256(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function saveCard(form, existing, base = existing) {
    const formStatus = form.querySelector('.card-editor-form-status');
    let card;
    let move;
    let nextMetadata;
    let errors;
    try {
      card = readCardForm(form, base);
      move = existing && existing.path !== card.path ? { from: existing.path, to: card.path } : null;
      nextMetadata = candidateMetadata(card, existing);
      const existingPaths = cards().map(item => item.path).filter(path => path !== existing?.path);
      const pathErrors = validateCardPath(card.path, existingPaths);
      const catalogErrors = validateCardCatalog(nextMetadata);
      const changes = { 'metadata.json': JSON.stringify(nextMetadata, null, 2) };
      if (move) changes[move.from] = null;
      if (move && !pickedImage) {
        setStatus(formStatus, 'Choose replacement art when changing the repository path.', 'error'); return;
      }
      if (!existing && !pickedImage) {
        setStatus(formStatus, 'Choose a PNG file for the new card.', 'error'); return;
      }
      const changeErrors = validateCardChanges(metadata, changes);
      errors = [...pathErrors, ...catalogErrors, ...changeErrors];
    } catch (error) {
      setStatus(formStatus, error.message || 'Could not validate card changes.', 'error');
      return;
    }
    if (errors.length) { setStatus(formStatus, errors[0], 'error'); return; }
    if (pickedImage && !uploadImage) { setStatus(formStatus, 'Image upload is unavailable in this view.', 'error'); return; }
    const duplicateName = findDuplicateCardNames(nextMetadata)
      .some(name => name.normalize('NFC').toLocaleLowerCase() === card.name.normalize('NFC').toLocaleLowerCase());
    const changed = existing ? CARD_FIELDS.filter(field => JSON.stringify(existing[field] ?? null) !== JSON.stringify(card[field] ?? null)) : CARD_FIELDS;

    const details = [
      changed.length ? `Changed fields: ${changed.join(', ')}` : 'Metadata unchanged',
      move ? `Move artwork: ${move.from} → ${move.to}` : '',
      pickedImage ? `Upload PNG: ${card.path}` : '',
    ].filter(Boolean);

    const starters = move ? starterDecksUsingPath(existing.path) : [];
    const warnings = [];
    if (duplicateName) warnings.push('Another card already has this name.');
    if (starters.length) warnings.push(`Moving this path breaks starter deck references: ${starters.join(', ')}.`);

    const ok = await confirmDialog({
      title: `${draftKind === 'add' ? 'Add' : 'Update'} ${card.name || 'card'}`,
      message: '',
      details,
      warning: warnings.join(' '),
      confirmLabel: 'Save',
    });
    if (!ok) return;

    const op = makeOperationKey('card');
    const fileChanges = [{ path: 'metadata.json', content: JSON.stringify(nextMetadata, null, 2) }];
    const imageRefs = [];
    if (move) fileChanges.push({ path: move.from, content: null });
    if (pickedImage) {
      try {
        const hash = await sha256(pickedImage.bytes);
        await uploadImage({ operationId: op, path: card.path, bytes: pickedImage.bytes, sha256: hash, baseSha: headSha, file: pickedImage.file });
        imageRefs.push({ path: card.path, sha256: hash });
      } catch (error) {
        setStatus(formStatus, error.message || 'Artwork upload failed.', 'error'); return;
      }
    }
    const subject = draftKind === 'add' ? `Add ${card.name || 'card'}` : `Update ${card.name || 'card'}`;
    const save = form.querySelector('.card-editor-save');
    save.disabled = true;
    setStatus(formStatus, 'Saving…');
    try {
      const result = await request('/api/admin/cards/commit', {
        method: 'POST', body: { operationId: op, baseSha: headSha, message: subject.slice(0, 120), changes: fileChanges, images: imageRefs, move },
      });
      if (result.status === 'saved-pending-sync') setStatus(formStatus, 'Saved. Catalog refresh pending.', 'warning');
      else setStatus(formStatus, 'Saved. Refreshing catalog…');
      dirty = false;
      selectedPath = card.path;
      draftKind = 'edit';
      await loadCatalog({ preserveDraft: false });
      const saved = cards().find(item => item.path === selectedPath);
      if (saved) {
        renderForm(copy(saved));
        setStatus(editor.querySelector('.card-editor-form-status'), result.status === 'saved-pending-sync' ? 'Saved. Catalog refresh pending.' : 'Saved', result.status === 'saved-pending-sync' ? 'warning' : 'success');
      } else clearEditor();
    } catch (error) {
      if (error.status === 409 || error.currentSha) {
        setStatus(formStatus, 'Catalog changed remotely. Refresh before saving.', 'conflict');
        refresh.dataset.serverHead = error.currentSha ?? error.data?.currentSha ?? '';
      } else setStatus(formStatus, error.message || 'Save failed.', 'error');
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
    const operation = makeOperationKey('card');
    try {
      const result = await request('/api/admin/cards/commit', {
        method: 'POST', body: {
          operationId: operation, baseSha: headSha, message: `Remove ${original.name || 'card'}`.slice(0, 120),
          changes: [{ path: 'metadata.json', content: JSON.stringify(next, null, 2) }, { path: original.path, content: null }], images: [],
        },
      });
      setStatus(status, result.status === 'saved-pending-sync' ? 'Saved. Catalog refresh pending.' : 'Card removed.');
      dirty = false; selectedPath = ''; clearEditor(); await loadCatalog({ preserveDraft: false });
    } catch (error) {
      setStatus(status, error.status === 409 ? 'Catalog changed remotely. Refresh before removing.' : error.message, 'error');
    }
  }

  async function loadCatalog({ preserveDraft = true } = {}) {
    if (dirty && preserveDraft) {
      const ok = await confirmDialog({
        title: 'Refresh catalog',
        message: 'Discard unsaved changes and refresh?',
        confirmLabel: 'Discard and refresh',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      setStatus(status, 'Loading catalog…');
      const result = await request('/api/admin/cards');
      if (!result?.metadata || !Array.isArray(result.metadata.cards) || !isCatalogSha(result.headSha ?? '')) {
        throw new Error('The card catalog response is incomplete.');
      }
      metadata = result.metadata;
      headSha = result.headSha;
      deckReferences = result.deckReferences ?? {};
      deckReferencesComplete = result.deckReferencesComplete !== false;
      dirty = false;
      setStatus(status, `${cards().length} cards · ${headSha.slice(0, 7)}`);
      renderList();
      if (selectedPath) {
        const selected = cards().find(card => card.path === selectedPath);
        if (selected) renderForm(copy(selected));
        else { selectedPath = ''; clearEditor(); setStatus(status, 'Selected card was removed.', 'warning'); }
      } else clearEditor();
    } catch (error) {
      setStatus(status, error.message || 'Could not load the card catalog.', 'error');
    }
  }

  add.addEventListener('click', async () => {
    if (!metadata) return;
    if (bulkMode) { bulkMode = false; bulkPanel.hidden = true; bulkSelected.clear(); }
    if (dirty) {
      const ok = await confirmDialog({
        title: 'Discard unsaved changes',
        message: 'Discard unsaved changes?',
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!ok) return;
    }
    draftKind = 'add'; selectedPath = ''; dirty = false;
    const card = defaultCard();
    card.path = 'Blood/New Card.png';
    renderForm(card); dirty = true; showEditor();
  });
  refresh.addEventListener('click', () => loadCatalog({ preserveDraft: true }));
  search.addEventListener('input', renderList);
  deckFilter.addEventListener('change', renderList);
  if (!canEdit()) {
    add.disabled = true;
    refresh.disabled = true;
    bulkToggle.disabled = true;
    setStatus(status, 'Admin access required.', 'error');
    return { refresh: loadCatalog, destroy: () => root.replaceChildren() };
  }
  if (!uploadImage) setStatus(status, 'Image upload unavailable; metadata only.');
  loadCatalog({ preserveDraft: false });

  return {
    refresh: () => loadCatalog({ preserveDraft: true }),
    destroy() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      root.replaceChildren();
    },
  };
}
