import { el } from './dom.js';
import { confirmDialog } from './ui-dialogs.js';

const ENDPOINT = '/api/admin/cards/queue';

function button(label, className, onClick) {
  const control = el('button', { className, text: label });
  control.type = 'button';
  control.addEventListener('click', onClick);
  return control;
}

function kindOf(row) {
  if (!row.original) return 'add';
  return row.card ? 'edit' : 'remove';
}

function labelFor(row, kind, isLocal, isLocked, isBusy) {
  if (row.failure) return 'Save failed';
  if (isLocal) return row.file ? 'Uploading…' : 'Saving…';
  if (isLocked) return 'In batch';
  if (isBusy) return 'Another admin';
  if (kind === 'add') return 'New';
  if (kind === 'remove') return 'Removed';
  return '';
}

function beforeUnload(event) {
  event.preventDefault();
  event.returnValue = '';
}

export function mountQueue({
  request,
  container,
  selectCard,
  onChange,
  onPublish,
  onSaved,
  canDiscard,
}) {
  const panel = el('aside', { className: 'card-queue' });
  panel.setAttribute('aria-label', 'Queued changes');

  const bar = el('div', { className: 'card-queue-bar' });
  const items = el('div', { className: 'card-queue-items' });
  const summary = el('span', { className: 'card-queue-summary' });
  const chips = el('div', { className: 'card-queue-chips' });
  items.append(summary, chips);

  const actions = el('div', { className: 'card-queue-actions' });
  const cancel = button('Cancel batch', 'atlas-ghost card-queue-cancel', cancelBatch);
  cancel.title = 'Stop preparing commits and keep all drafts';
  const publish = button('Publish', 'atlas-primary card-queue-publish', publishBatch);
  actions.append(cancel, publish);

  bar.append(items, actions);

  const note = el('p', { className: 'card-queue-note' });
  note.setAttribute('role', 'status');

  panel.append(bar, note);
  container.append(panel);

  let state = { drafts: [], busy: [], batch: null };
  let selectedPath = '';
  let publishing = false;
  let errorText = '';
  let pending = Promise.resolve();
  let destroyed = false;

  // Overlay local edits on each server snapshot, including replies to older saves.
  const local = new Set();
  const previews = new Set();

  const post = body => request(ENDPOINT, { method: 'POST', body });
  const locked = row => Boolean(state.batch?.versions.includes(row.version));
  const busy = path => state.busy.includes(path?.normalize('NFC').toLocaleLowerCase('en-US'));

  function visible() {
    const rows = [...state.drafts];
    for (const job of local) {
      const isPendingUndo = !job.original && !job.card && !job.failure;
      const index = job.version ? rows.findIndex(row => row.version === job.version) : -1;
      if (isPendingUndo) {
        if (index >= 0) rows.splice(index, 1);
        continue;
      }
      if (index < 0) rows.push(job);
      else rows[index] = job;
    }
    return rows;
  }

  const find = path => visible().find(item => item.card?.path === path);

  function kind(path) {
    const row = find(path);
    return row ? kindOf(row) : '';
  }

  function warn(message) {
    errorText = message;
    draw();
  }

  function serialize(fn) {
    const task = pending.then(fn);
    pending = task.catch(() => {});
    return task;
  }

  function apply(next) {
    state = next;
    draw();
    onChange(visible());
  }

  const reload = () => serialize(async () => apply(await request(ENDPOINT)));

  const mutate = body => serialize(async () => {
    const next = await post(body);
    errorText = '';
    apply(next);
  });

  async function cancelBatch() {
    if (!state.batch) return;
    try {
      await mutate({ action: 'cancel', id: state.batch.id });
    } catch (error) {
      warn(error.message);
    }
  }

  async function discardDraft(row, card) {
    if (!canDiscard(row)) {
      warn('Save or discard your unsaved edits before discarding this change.');
      return;
    }
    const confirmed = await confirmDialog({
      title: 'Discard queued change',
      message: `Discard the pending change to ${card.name}?`,
      confirmLabel: 'Discard',
      danger: true,
    });
    if (!confirmed) return;
    if (row.failure) {
      local.delete(row);
      errorText = '';
      apply(state);
      return;
    }
    try {
      await mutate({ action: 'undo', version: row.version });
    } catch (error) {
      warn(error.message);
    }
  }

  function renderChip(row) {
    const card = row.card || row.original || row.removed;
    const rowKind = kindOf(row);
    const isLocal = local.has(row);
    const isLocked = locked(row);
    const chip = el('div', { className: 'card-queue-chip' });
    chip.dataset.kind = row.failure ? 'error' : rowKind;

    const actionWord = rowKind === 'add' ? 'Added' : rowKind === 'remove' ? 'Removed' : 'Edited';
    const open = button('', 'card-queue-open', () => selectCard(card.path));
    open.disabled = !row.card;
    open.dataset.path = card.path;
    open.setAttribute('aria-current', String(card.path === selectedPath));
    open.title = `${actionWord}: ${card.name}`;

    const dot = el('span', { className: 'card-queue-dot' });
    dot.setAttribute('aria-hidden', 'true');
    open.append(dot, el('span', { className: 'card-queue-name', text: card.name }));

    const meta = labelFor(row, rowKind, isLocal, isLocked, busy(card.path));
    if (meta) open.append(el('span', { className: 'card-queue-meta', text: meta }));

    chip.append(open);

    if (row.failure) {
      chip.append(button('Retry', 'card-queue-retry', () => send(row)));
    }

    const discard = button('×', 'card-queue-discard', () => discardDraft(row, card));
    discard.title = `Discard change to ${card.name}`;
    discard.setAttribute('aria-label', discard.title);
    discard.disabled = (isLocal && !row.failure) || isLocked || (publishing && !state.batch);
    chip.append(discard);

    return chip;
  }

  function draw() {
    if (destroyed) return;
    if (local.size) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);

    const { batch } = state;
    const drafts = visible();
    const failed = drafts.find(row => row.failure);
    const total = batch?.versions.length ?? drafts.length;

    panel.hidden = drafts.length === 0 && !errorText && !batch;

    if (publishing) summary.textContent = `Publishing · ${batch?.done ?? 0}/${total}`;
    else if (failed) summary.textContent = `Save failed · ${drafts.length}`;
    else if (local.size) summary.textContent = `Saving · ${local.size}`;
    else summary.textContent = `Queued · ${drafts.length}`;

    chips.replaceChildren(...drafts.map(renderChip));

    let noteText = '';
    if (failed) noteText = failed.failure;
    else if (errorText) noteText = errorText;
    else if (local.size) noteText = 'Keep this tab open until saves finish.';
    else if (batch) {
      noteText = `${batch.done} of ${total} prepared. ${publishing ? 'Keep this tab open.' : 'Resume to finish publishing.'}`;
    }

    note.textContent = noteText;
    note.hidden = !noteText;
    note.classList.toggle('is-error', Boolean(errorText || failed));

    if (!total) publish.textContent = 'Publish';
    else if (publishing) publish.textContent = 'Publishing…';
    else if (batch) publish.textContent = 'Resume publish';
    else publish.textContent = `Publish ${total} change${total === 1 ? '' : 's'}`;
    publish.disabled = local.size > 0 || publishing || !total;

    cancel.hidden = publishing || !batch || batch.done === total;
  }

  async function publishBatch() {
    if (publishing || local.size) return;

    if (!state.batch) {
      const count = state.drafts.length;
      if (!count) return;
      const confirmed = await confirmDialog({
        title: `Publish ${count} ${count === 1 ? 'change' : 'changes'}`,
        message: `Commit ${count === 1 ? 'this card' : 'these cards'} to the card catalog (one commit per card)?`,
        details: state.drafts.map(row => {
          const verb = !row.original ? 'Add' : row.card ? 'Update' : 'Remove';
          return `${verb} ${(row.card || row.original).name}`;
        }),
        confirmLabel: 'Publish',
      });
      if (!confirmed || publishing || local.size) return;
    }

    publishing = true;
    errorText = '';
    const versions = state.drafts.map(row => row.version);
    draw();

    try {
      if (!state.batch) {
        const result = await post({ action: 'start', versions });
        state.batch = { ...result, versions };
        draw();
      }
      const id = state.batch.id;
      while (true) {
        const result = await post({ action: 'step', id });
        if (result.published) {
          await serialize(async () => {
            const next = await request(ENDPOINT);
            onPublish(result);
            apply(next);
          });
          break;
        }
        if (state.batch?.id !== id) throw new Error('Refresh the editor to check this batch.');
        state.batch.done = result.done;
        draw();
      }
    } catch (error) {
      await reload().catch(() => {});
      warn(error.message);
    } finally {
      publishing = false;
      draw();
    }
  }

  function send(job) {
    job.failure = '';
    job.sending = true;
    draw();
    serialize(async () => {
      const { original, card, version, base_sha, file, revision } = job;
      try {
        const undo = !card && !original;
        let art = null;
        if (file && card) {
          art = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          });
        }
        const next = undo
          ? (version ? await post({ action: 'undo', version }) : state)
          : await post({ action: 'save', original, card, version, baseSha: base_sha, art, revision });
        state = next;
        job.version = revision;
        if (job.file === file) job.file = null;
        if (job.revision !== revision) {
          send(job);
          return;
        }
        local.delete(job);
        if (undo && !destroyed) onChange(visible());
        if (!destroyed && card) onSaved(card.path);
      } catch (error) {
        job.failure = error.message || 'Could not save. Retry to keep this change.';
        if (!destroyed && job.card) onSaved(job.card.path, job.failure);
      }
      job.sending = false;
      draw();
    });
  }

  draw();

  return {
    reload,
    find,
    kind,
    busy,
    select(path) {
      selectedPath = path;
      for (const btn of chips.querySelectorAll('.card-queue-open')) {
        btn.setAttribute('aria-current', String(btn.dataset.path === path));
      }
    },
    status(path) {
      const row = find(path);
      if (row?.failure) return 'Save failed · Retry in queue';
      if (local.has(row)) return row.file ? 'Uploading artwork…' : 'Saving to queue…';
      return row ? 'Saved to queue' : 'No unsaved changes';
    },
    get saving() { return local.size > 0; },
    get publishing() { return publishing; },
    image(path) {
      const row = find(path);
      if (row?.preview) return row.preview;
      return row?.hasArt ? `${ENDPOINT}?art=${row.version}` : '';
    },
    save(existing, card, baseSha, file) {
      const prior = existing && find(existing.path);
      if (prior && (locked(prior) || (publishing && !state.batch))) {
        throw new Error('This card is publishing. You can still edit other cards.');
      }
      const job = local.has(prior) ? prior : {
        version: prior?.version,
        original: prior ? prior.original : existing,
        base_sha: prior?.base_sha ?? baseSha,
        hasArt: prior?.hasArt,
      };
      if (file) {
        job.file = file;
        job.preview = URL.createObjectURL(file);
        previews.add(job.preview);
      }
      if (!card) job.removed = existing;
      job.card = card;
      job.revision = crypto.randomUUID();
      local.add(job);
      errorText = '';
      if (!job.sending) send(job);
      else draw();
      onChange(visible(), true);
    },
    destroy() {
      destroyed = true;
      window.removeEventListener('beforeunload', beforeUnload);
      for (const url of previews) URL.revokeObjectURL(url);
    },
  };
}
