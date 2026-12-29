import { bracketLayout } from './bracket-layout.js';
import './event-dashboard.css';
import { accountRequest, atlasAccount } from './account-menu.js';
import { identity } from './inventory.js';
import { RESOURCES } from './catalog.js';
import { el as domEl, isAdminUser, modeLabel, pill, tokenIcon } from './dom.js';
import { MODE_DETAILS } from './modes.js';
import { buildOptimisticSeedDetail, isInitialSeedMatch, reorderSeeds, resolveListDropTarget, swapSeeds } from './seeding.js';
import { confirmDialog } from './ui-dialogs.js';

const el = (tag, text, className) => domEl(tag, { className, text });

const statusLabel = status => ({
  open: 'Signups open',
  live: 'Live',
  completed: 'Completed',
})[status] ?? status;

const statusTone = status => ({
  open: 'success',
  live: 'accent',
  completed: 'muted',
})[status] ?? 'muted';

function dateText(unixSeconds) {
  if (!unixSeconds) return '';
  return new Date(Number(unixSeconds) * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function toDatetimeLocal(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

function createGripIcon(className) {
  const wrap = el('span', null, className);
  wrap.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 12 16');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'currentColor');
  for (const [cx, cy] of [[3.5, 3], [8.5, 3], [3.5, 8], [8.5, 8], [3.5, 13], [8.5, 13]]) {
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', String(cx));
    dot.setAttribute('cy', String(cy));
    dot.setAttribute('r', '1.25');
    svg.append(dot);
  }
  wrap.append(svg);
  return wrap;
}

export function mountEventDashboard(root, {
  catalog = null,
  getSavedDecks = () => [],
  onBuildDeck = null,
  onExportDeck = null,
  onCopyDeck = null,
  attachPreview = null,
  openCardPreview = null,
} = {}) {
  const lifecycle = new AbortController();
  const pathEventId = () => /^\/events\/([a-f0-9]{64})$/.exec(location.pathname)?.[1] || null;
  let selectedId = pathEventId();
  let currentDetail = null;
  let lastDetailSig = '';
  let pollTimer = null;
  let stopped = false;
  let isDragging = false;
  let activeDragCleanup = null;
  let deferredServerDetail = null;
  let needsReloadAfterDrag = false;
  let detailVersion = 0;
  let pendingSeedOrder = null;
  let seedSavePromise = null;
  let seedSaveHadError = false;

  const catalogMaps = (() => {
    const cards = [
      ...Object.values(catalog?.decks || {}).flat(),
      ...(catalog?.resources || []),
    ].filter(card => card && identity(card));
    return new Map(cards.map(card => [identity(card), card]));
  })();

  const layout = el('section', null, 'event-dashboard atlas-panel');
  const header = el('header', null, 'event-dashboard__header');
  const titleBlock = el('div');
  titleBlock.append(el('h2', 'Tournaments'));
  const toolbar = el('div', null, 'event-dashboard__toolbar');
  header.append(titleBlock, toolbar);

  const message = el('p', '', 'event-dashboard__message');
  message.setAttribute('role', 'status');

  const columns = el('div', null, 'event-dashboard__columns');
  const list = el('div', null, 'event-dashboard__list');
  const detail = el('section', null, 'event-dashboard__detail');
  columns.append(list, detail);
  layout.append(header, message, columns);
  root.append(layout);

  function showMessage(text = '') {
    message.textContent = text;
  }

  function makeButton(text, action, disabled = false) {
    const button = el('button', text);
    button.type = 'button';
    button.disabled = disabled;
    button.addEventListener('click', action);
    return button;
  }

  function cancelActiveDrag() {
    try {
      activeDragCleanup?.();
    } finally {
      activeDragCleanup = null;
      isDragging = false;
    }
  }

  function resetSeedSession() {
    cancelActiveDrag();
    pendingSeedOrder = null;
    deferredServerDetail = null;
    needsReloadAfterDrag = false;
    detailVersion += 1;
  }

  async function waitForSeedSave() {
    if (seedSavePromise) await seedSavePromise;
    return !seedSaveHadError;
  }

  function reconcileAfterDrag() {
    if (needsReloadAfterDrag) {
      needsReloadAfterDrag = false;
      loadDetail(true);
    } else if (deferredServerDetail && deferredServerDetail.event?.id === selectedId) {
      const next = deferredServerDetail;
      deferredServerDetail = null;
      detailVersion += 1;
      applyDetail(next);
    }
  }

  function commitSeedOrder(eventId, nextIds) {
    if (!currentDetail || currentDetail.event?.id !== eventId || currentDetail.event?.status !== 'open') return;
    const optimistic = buildOptimisticSeedDetail(currentDetail, nextIds);
    if (!optimistic) return;

    detailVersion += 1;
    deferredServerDetail = null;
    needsReloadAfterDrag = false;
    applyDetail(optimistic);
    pendingSeedOrder = { eventId, seeds: [...nextIds] };
    if (seedSavePromise) return;

    seedSaveHadError = false;
    seedSavePromise = (async () => {
      try {
        while (pendingSeedOrder && !stopped) {
          const job = pendingSeedOrder;
          pendingSeedOrder = null;
          if (job.eventId !== selectedId) break;
          const payload = await accountRequest(`/api/events/${encodeURIComponent(job.eventId)}`, {
            method: 'PATCH',
            body: { seeds: job.seeds },
          });
          if (stopped || job.eventId !== selectedId) break;
          showMessage('');
          if (!pendingSeedOrder) {
            if (isDragging) {
              deferredServerDetail = payload;
            } else {
              detailVersion += 1;
              applyDetail(payload);
            }
          }
        }
      } catch (error) {
        pendingSeedOrder = null;
        seedSaveHadError = true;
        if (!stopped) {
          showMessage(error.message);
          if (isDragging) needsReloadAfterDrag = true;
          else await loadDetail(true);
        }
      } finally {
        seedSavePromise = null;
      }
    })();
  }

  async function mutate(path, { method = 'POST', body } = {}) {
    detailVersion += 1;
    try {
      const payload = await accountRequest(path, { method, body });
      showMessage('');
      if (payload?.event) {
        detailVersion += 1;
        applyDetail(payload);
      } else {
        await loadDetail(true);
      }
      await loadEvents();
      return payload;
    } catch (error) {
      showMessage(error.message);
      throw error;
    }
  }

  function applyDetail(data) {
    const sig = JSON.stringify(data);
    currentDetail = data;
    if (sig === lastDetailSig) return;
    lastDetailSig = sig;
    schedulePoll();
    renderDetail(data);
  }

  async function loadDetail(force = false) {
    if (!selectedId) return;
    if (!force && (isDragging || seedSavePromise || pendingSeedOrder)) return;
    const requestedId = selectedId;
    const versionAtStart = detailVersion;
    try {
      const data = await accountRequest(`/api/events/${encodeURIComponent(requestedId)}`);
      if (stopped || requestedId !== selectedId || isDragging) return;
      if (!force && detailVersion !== versionAtStart) return;
      if (force) {
        lastDetailSig = '';
        detailVersion += 1;
      }
      applyDetail(data);
    } catch (error) {
      if (stopped || requestedId !== selectedId) return;
      showMessage(error.message);
    }
  }

  async function loadEvents() {
    try {
      const data = await accountRequest('/api/events');
      if (stopped) return;
      const events = Array.isArray(data.events) ? data.events : [];

      if (!selectedId && events.length) {
        selectedId = events[0].id;
        lastDetailSig = '';
        loadDetail(true);
        schedulePoll();
      }

      const archiveWasOpen = list.querySelector('.event-dashboard__archive')?.open;
      list.replaceChildren();
      if (!events.length) {
        list.append(el('p', 'No tournaments yet.', 'event-dashboard__empty'));
        if (!selectedId) detail.replaceChildren();
        return;
      }

      for (const [group, targetStatus] of [
        ['Live', 'live'],
        ['Signups open', 'open'],
        ['Past', 'completed'],
      ]) {
        const matching = events.filter(event => event.status === targetStatus);
        if (!matching.length) continue;
        const past = targetStatus === 'completed';
        const section = el(past ? 'details' : 'section', null, 'event-dashboard__group');
        if (past) {
          section.classList.add('event-dashboard__archive');
          section.open = archiveWasOpen || matching.some(event => event.id === selectedId);
        }
        section.append(el(past ? 'summary' : 'h3', past ? 'Past tournaments' : group));

        for (const event of matching) {
          const card = el('article', null, 'event-dashboard__event');
          const button = makeButton('', async () => {
            resetSeedSession();
            selectedId = event.id;
            history.pushState({ atlasEvent: event.id }, '', `/events/${event.id}`);
            lastDetailSig = '';
            for (const row of list.querySelectorAll('[aria-current]')) row.removeAttribute('aria-current');
            button.setAttribute('aria-current', 'true');
            await loadDetail(true);
            detail.querySelector('h3')?.focus();
            schedulePoll();
          });
          button.classList.add('event-dashboard__event-link');
          if (event.id === selectedId) button.setAttribute('aria-current', 'true');
          button.append(el('span', event.title, 'event-dashboard__event-title'));

          const meta = el('span', null, 'event-dashboard__meta');
          const count = event.playerCount != null ? ` · ${event.playerCount} players` : '';
          const modeText = event.mode === 'pack' ? `${modeLabel(event.mode)} (${event.packCount})` : modeLabel(event.mode);
          meta.append(el('span', `${modeText}${count}`), pill(statusLabel(event.status), statusTone(event.status)));
          button.append(meta);
          card.append(button);
          section.append(card);
        }
        list.append(section);
      }
    } catch (error) {
      showMessage(error.message);
    }
  }

  function openDeckModal(player, event) {
    if (!player?.deck) return;
    const dialog = el('dialog', null, 'atlas-dialog event-deck-dialog');
    dialog.setAttribute('aria-label', `${player.name}'s deck`);

    const heading = el('div', null, 'atlas-dialog-heading');
    const titleWrap = el('div', null, 'event-deck-dialog__title');
    titleWrap.append(el('h2', `${player.name}'s deck`), pill(modeLabel(event.mode), 'accent'));
    const closeX = makeButton('×', () => dialog.close());
    closeX.className = 'atlas-modal-x';
    closeX.setAttribute('aria-label', 'Close');
    heading.append(titleWrap, closeX);
    dialog.append(heading);

    const totals = { Blood: 0, Heart: 0, Brain: 0, Soul: 0, Eye: 0 };
    for (const [cardPath, count] of Object.entries(player.deck.main || {})) {
      const card = catalogMaps.get(cardPath);
      if (!card?.cost) continue;
      for (const r of RESOURCES) if (card.cost[r]) totals[r] += Number(card.cost[r]) * Number(count);
    }
    const breakdown = el('div', null, 'event-deck-dialog__breakdown');
    for (const r of RESOURCES) {
      if (!totals[r]) continue;
      const chip = el('span', null, 'breakdown-chip');
      chip.append(tokenIcon(r), document.createTextNode(String(totals[r])));
      breakdown.append(chip);
    }
    if (breakdown.childElementCount) dialog.append(breakdown);

    const sections = el('div', null, 'atlas-deck-sections');
    for (const [sectionKey, label] of [['main', 'Main deck'], ['resource', 'Resource deck']]) {
      const sec = el('section', null, 'atlas-deck-section');
      const entries = Object.entries(player.deck[sectionKey] || {});
      const total = entries.reduce((sum, [, count]) => sum + Number(count), 0);
      const h3 = el('h3');
      h3.append(el('span', label), el('span', String(total), 'atlas-deck-section-count'));
      sec.append(h3);
      const ul = document.createElement('ul');
      for (const [cardPath, count] of entries) {
        const card = catalogMaps.get(cardPath);
        const li = el('li', null, 'atlas-deck-card-row');
        if (card?.url) {
          const img = document.createElement('img');
          img.src = card.url;
          img.alt = '';
          img.loading = 'lazy';
          li.append(img);
        }
        li.append(el('span', card?.name ?? cardPath, 'atlas-deck-card-name'), el('span', `×${count}`, 'atlas-deck-card-count'));
        if (card?.url) {
          attachPreview?.(li, card);
          if (openCardPreview) {
            li.tabIndex = 0;
            li.addEventListener('click', () => openCardPreview(card));
          }
        }
        ul.append(li);
      }
      sec.append(ul);
      sections.append(sec);
    }
    dialog.append(sections);

    const actions = el('div', null, 'atlas-dialog-actions');
    if (onExportDeck) {
      const mainBtn = makeButton('Export TTSim Main', async () => {
        mainBtn.disabled = true;
        try { await onExportDeck('main', player.deck); }
        catch (err) { showMessage(err.message); }
        finally { mainBtn.disabled = false; }
      });
      mainBtn.className = 'atlas-primary';
      const resBtn = makeButton('Export TTSim Resource', async () => {
        resBtn.disabled = true;
        try { await onExportDeck('resource', player.deck); }
        catch (err) { showMessage(err.message); }
        finally { resBtn.disabled = false; }
      });
      actions.append(mainBtn, resBtn);
    }
    if (onCopyDeck) {
      const copyBtn = makeButton('Copy to My Decks', async () => {
        copyBtn.disabled = true;
        try {
          await onCopyDeck({
            name: `${player.name} - ${event.title}`,
            mode: event.mode,
            contents: player.deck,
            casualPool: {},
            packsOpened: 0,
          });
          copyBtn.textContent = 'Copied';
        } catch (err) {
          copyBtn.disabled = false;
          showMessage(err.message);
        }
      });
      copyBtn.className = 'atlas-ghost';
      actions.append(copyBtn);
    }
    const closeBtn = makeButton('Close', () => dialog.close());
    closeBtn.className = 'atlas-ghost';
    actions.append(closeBtn);
    dialog.append(actions);

    dialog.addEventListener('click', evt => { if (evt.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  async function resolveMatch(event, match, action, playerId) {
    const body = { action, playerId, game: match.games.length + 1 };
    const url = `/api/events/${encodeURIComponent(event.id)}/matches/${encodeURIComponent(match.matchId)}/resolve`;

    try {
      detailVersion += 1;
      const res = await accountRequest(url, { method: 'POST', body });
      showMessage('');
      detailVersion += 1;
      applyDetail(res);
      await loadEvents();
    } catch (error) {
      if (error.data?.requiresConfirm) {
        const count = error.data.affectedCount || 1;
        const ok = await confirmDialog({
          title: 'Reset downstream matches?',
          message: `Changing this match will reset ${count} downstream ${count === 1 ? 'match' : 'matches'}.`,
          confirmLabel: 'Reset & save',
          danger: true,
        });
        if (!ok) return;
        await mutate(url, { body: { ...body, confirmReset: true } });
        return;
      }
      showMessage(error.message);
      if (error.status === 409) await loadDetail(true);
    }
  }

  function createAutoScroller(scrollContainer, onScroll) {
    let rafId = 0;
    let active = false;
    let lastClientY = 0;

    const tick = () => {
      rafId = 0;
      if (!active || !scrollContainer) return;
      const rect = scrollContainer === document.documentElement || scrollContainer === document.body
        ? { top: 0, bottom: window.innerHeight }
        : scrollContainer.getBoundingClientRect();
      const edge = 56;
      let delta = 0;
      if (lastClientY < rect.top + edge) {
        const ratio = Math.min(1, (rect.top + edge - lastClientY) / edge);
        delta = -Math.ceil(ratio * 14);
      } else if (lastClientY > rect.bottom - edge) {
        const ratio = Math.min(1, (lastClientY - (rect.bottom - edge)) / edge);
        delta = Math.ceil(ratio * 14);
      }
      if (delta !== 0) {
        const before = scrollContainer.scrollTop;
        scrollContainer.scrollTop += delta;
        if (scrollContainer.scrollTop !== before) onScroll?.();
      }
      rafId = requestAnimationFrame(tick);
    };

    return {
      update(clientY) {
        lastClientY = clientY;
        if (!active && scrollContainer) {
          active = true;
          rafId = requestAnimationFrame(tick);
        }
      },
      stop() {
        active = false;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      },
    };
  }

  function startPointerDrag({ pointerId, startX, startY, onStart, onMove, onEnd }) {
    let started = false;
    let lastX = startX;
    let lastY = startY;
    const dragAc = new AbortController();
    let autoScroller = null;

    const finish = commit => {
      dragAc.abort();
      autoScroller?.stop();
      autoScroller = null;
      document.body.classList.remove('is-dragging-seeds');
      const didStart = started;
      started = false;
      isDragging = false;
      if (activeDragCleanup === cancel) activeDragCleanup = null;
      onEnd({ didStart, commit });
    };

    const cancel = () => finish(false);
    activeDragCleanup = cancel;

    const onAutoScroll = () => {
      if (started) onMove(lastX, lastY);
    };

    window.addEventListener('pointermove', evt => {
      if (evt.pointerId !== pointerId) return;
      lastX = evt.clientX;
      lastY = evt.clientY;
      if (!started) {
        if (Math.hypot(lastX - startX, lastY - startY) < 5) return;
        started = true;
        isDragging = true;
        document.body.classList.add('is-dragging-seeds');
        try { window.getSelection()?.removeAllRanges(); } catch {}
        onStart();
        const scrollContainer = root.closest('#atlas-page') || document.scrollingElement || document.documentElement;
        autoScroller = createAutoScroller(scrollContainer, onAutoScroll);
      } else {
        evt.preventDefault();
      }
      autoScroller?.update(lastY);
      onMove(lastX, lastY);
    }, { signal: dragAc.signal });

    window.addEventListener('pointerup', evt => {
      if (evt.pointerId === pointerId) finish(true);
    }, { signal: dragAc.signal });

    window.addEventListener('pointercancel', evt => {
      if (evt.pointerId === pointerId) finish(false);
    }, { signal: dragAc.signal });

    window.addEventListener('blur', () => finish(false), { signal: dragAc.signal });

    window.addEventListener('keydown', evt => {
      if (evt.key === 'Escape') {
        evt.preventDefault();
        finish(false);
      }
    }, { signal: dragAc.signal });
  }

  function attachRosterDrag(rosterList, event, players) {
    rosterList.addEventListener('pointerdown', evt => {
      if (isDragging || !evt.isPrimary || (evt.pointerType === 'mouse' && evt.button !== 0)) return;
      if (evt.target.closest('button, a, input, select, textarea')) return;
      const row = evt.target.closest('li.is-draggable');
      if (!row) return;
      const isTouch = evt.pointerType === 'touch';
      if (isTouch && !evt.target.closest('.event-dashboard__drag-handle')) return;
      if (isTouch) evt.preventDefault();

      const fromIndex = Number(row.dataset.index);
      if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= players.length) return;
      const player = players[fromIndex];
      const rowRect = row.getBoundingClientRect();
      const offsetX = evt.clientX - rowRect.left;
      const offsetY = evt.clientY - rowRect.top;

      let targetIndex = fromIndex;
      let ghost = null;
      let ghostSeed = null;
      let indicatedRow = null;
      let indicatedClass = '';

      const clearIndicator = () => {
        if (indicatedRow && indicatedClass) indicatedRow.classList.remove(indicatedClass);
        indicatedRow = null;
        indicatedClass = '';
      };

      startPointerDrag({
        pointerId: evt.pointerId,
        startX: evt.clientX,
        startY: evt.clientY,
        onStart() {
          row.classList.add('is-dragging');
          ghost = el('div', null, 'event-dashboard__drag-ghost');
          ghost.style.width = `${rowRect.width}px`;
          ghostSeed = el('span', `#${fromIndex + 1}`, 'event-dashboard__seed');
          ghost.append(
            createGripIcon('event-dashboard__drag-handle'),
            ghostSeed,
            el('span', player?.name || 'Player', 'event-dashboard__entrant-name'),
          );
          document.body.append(ghost);
        },
        onMove(clientX, clientY) {
          if (!ghost) return;
          ghost.style.transform = `translate3d(${clientX - offsetX}px, ${clientY - offsetY}px, 0)`;
          const rows = [...rosterList.querySelectorAll(':scope > li.is-draggable')];
          const rects = rows.map(node => node.getBoundingClientRect());
          const result = resolveListDropTarget(rects, clientY, fromIndex);
          targetIndex = result.targetIndex;
          clearIndicator();
          if (result.indicatorIndex !== null && rows[result.indicatorIndex]) {
            indicatedRow = rows[result.indicatorIndex];
            indicatedClass = result.edge === 'after' ? 'is-drop-after' : 'is-drop-before';
            indicatedRow.classList.add(indicatedClass);
          }
          if (ghostSeed) {
            ghostSeed.textContent = `#${targetIndex + 1}`;
            ghostSeed.classList.toggle('is-target-changed', targetIndex !== fromIndex);
          }
        },
        onEnd({ didStart, commit }) {
          clearIndicator();
          row.classList.remove('is-dragging');
          ghost?.remove();
          ghost = null;
          ghostSeed = null;
          if (!didStart) return;
          if (commit && targetIndex !== fromIndex) {
            const nextOrder = reorderSeeds(players.map(p => p.userId), fromIndex, targetIndex);
            if (nextOrder) {
              commitSeedOrder(event.id, nextOrder);
              return;
            }
          }
          reconcileAfterDrag();
        },
      });
    }, { signal: lifecycle.signal });
  }

  function attachBracketSlotDrag(section, event, players) {
    const playerById = new Map(players.map(p => [p.userId, p]));
    section.addEventListener('pointerdown', evt => {
      if (isDragging || !evt.isPrimary || (evt.pointerType === 'mouse' && evt.button !== 0)) return;
      if (evt.target.closest('button, a, input, select, textarea')) return;
      const slot = evt.target.closest('.event-bracket-slot.is-seed-draggable');
      if (!slot) return;
      const isTouch = evt.pointerType === 'touch';
      if (isTouch && !evt.target.closest('.event-bracket-slot__grip')) return;
      if (isTouch) evt.preventDefault();

      const draggedUserId = slot.dataset.seedUserId;
      const draggedPlayer = playerById.get(draggedUserId);
      if (!draggedPlayer) return;

      const slotRect = slot.getBoundingClientRect();
      const offsetX = evt.clientX - slotRect.left;
      const offsetY = evt.clientY - slotRect.top;

      let targetSlot = null;
      let ghost = null;
      let ghostSeed = null;

      const clearTarget = () => {
        if (targetSlot) targetSlot.classList.remove('is-swap-target');
        targetSlot = null;
      };

      startPointerDrag({
        pointerId: evt.pointerId,
        startX: evt.clientX,
        startY: evt.clientY,
        onStart() {
          slot.classList.add('is-dragging');
          ghost = el('div', null, 'event-dashboard__drag-ghost event-dashboard__drag-ghost--slot');
          ghost.style.width = `${slotRect.width}px`;
          ghostSeed = el('span', `#${draggedPlayer.seed}`, 'event-dashboard__seed');
          ghost.append(
            createGripIcon('event-bracket-slot__grip'),
            ghostSeed,
            el('span', draggedPlayer.name || 'Player', 'event-bracket-slot__name'),
          );
          document.body.append(ghost);
        },
        onMove(clientX, clientY) {
          if (!ghost) return;
          ghost.style.transform = `translate3d(${clientX - offsetX}px, ${clientY - offsetY}px, 0)`;

          const slots = [...section.querySelectorAll('.event-bracket-slot.is-seed-draggable')];
          let hovered = null;
          for (const candidate of slots) {
            if (candidate.dataset.seedUserId === draggedUserId) continue;
            const r = candidate.getBoundingClientRect();
            if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
              hovered = candidate;
              break;
            }
          }

          clearTarget();
          if (hovered) {
            targetSlot = hovered;
            targetSlot.classList.add('is-swap-target');
          }

          if (ghostSeed) {
            const targetPlayer = hovered ? playerById.get(hovered.dataset.seedUserId) : null;
            if (targetPlayer) {
              ghostSeed.textContent = `#${draggedPlayer.seed} → #${targetPlayer.seed}`;
              ghostSeed.classList.add('is-target-changed');
            } else {
              ghostSeed.textContent = `#${draggedPlayer.seed}`;
              ghostSeed.classList.remove('is-target-changed');
            }
          }
        },
        onEnd({ didStart, commit }) {
          const targetUserId = targetSlot?.dataset.seedUserId || null;
          clearTarget();
          slot.classList.remove('is-dragging');
          ghost?.remove();
          ghost = null;
          ghostSeed = null;
          if (!didStart) return;
          if (commit && targetUserId && targetUserId !== draggedUserId) {
            const nextOrder = swapSeeds(players.map(p => p.userId), draggedUserId, targetUserId);
            if (nextOrder) {
              commitSeedOrder(event.id, nextOrder);
              return;
            }
          }
          reconcileAfterDrag();
        },
      });
    }, { signal: lifecycle.signal });
  }

  function renderBracket(event, matches, players, admin, me) {
    if (!matches.length) return null;
    const canEditSeeds = admin && event.status === 'open' && players.length >= 2;
    const playerById = new Map(players.map(p => [p.userId, p]));
    const section = el('section', null, 'event-dashboard__section event-bracket-section');
    const head = el('div', null, 'event-bracket__header');
    head.append(el('h4', event.status === 'open' ? 'Bracket preview' : 'Bracket'));
    if (canEditSeeds) {
      head.append(el('span', 'Drag players to swap seeds', 'event-dashboard__seed-hint'));
    }
    section.append(head);

    const layout = bracketLayout(matches);
    const number = m => layout.numbers.get(m.matchId);
    const directSeeds = new Set(matches.filter(m => m.status === 'bye' && m.bracket === 'winners').map(m => m.winnerId));

    const renderSlot = (playerId, match, isLiveLimited) => {
      const row = el('div', null, 'event-bracket-slot');
      if (!playerId) {
        row.classList.add('is-empty');
        return row;
      }
      const player = playerById.get(playerId);
      if (match.winnerId === playerId) row.classList.add('is-winner');
      else if (match.winnerId && match.winnerId !== playerId) row.classList.add('is-loser');

      const slotDraggable = canEditSeeds && Boolean(playerId) && (isInitialSeedMatch(match, players.length) || directSeeds.has(playerId));
      if (slotDraggable) {
        row.classList.add('is-seed-draggable');
        row.dataset.seedUserId = playerId;
        row.title = 'Drag onto another player to swap seeds';
        row.append(createGripIcon('event-bracket-slot__grip'));
      }

      if (player?.seed) row.append(el('span', String(player.seed), 'event-bracket-slot__seed'));
      row.append(el('span', player?.name || 'Player', 'event-bracket-slot__name'));

      if (isLiveLimited && player && !player.hasDeck && match.status !== 'done') {
        row.append(el('span', 'building', 'event-bracket-slot__tag'));
      }
      return row;
    };

    const renderMatchCard = match => {
      const card = el('div', null, 'event-bracket-match');
      card.dataset.status = match.status;
      const ids = [match.player1Id, match.player2Id];
      const active = match.status === 'ready' || match.status === 'disputed';
      const disputed = match.status === 'disputed';
      const playing = me && ids.includes(me.userId);
      const mine = me?.userId === match.player1Id ? match.p1Pick : match.p2Pick;
      const games = match.games ?? [];
      const game = games.length + 1;
      const limited = event.status === 'live' && event.mode === 'pack';
      const building = limited && ids.some(id => !playerById.get(id)?.hasDeck);
      const canManage = admin && event.status !== 'open' && (active || match.status === 'done');
      const top = el('div', null, 'event-bracket-match__top');
      const label = el('span', String(number(match)), 'event-bracket-match__id');
      top.append(label);
      if (active && event.status === 'live') {
        label.textContent += ` · Game ${game}`;
        if (disputed) top.append(pill('Disputed', 'danger'));
        else if (match.p1Pick || match.p2Pick) top.append(pill('1 pick', 'warning'));
        if (playing) {
          card.classList.add('is-mine');
          if (players.length > 4) {
            const jump = makeButton('Jump to my match', () => card.scrollIntoView({ block: 'center', inline: 'center' }));
            jump.className = 'atlas-ghost';
            head.append(jump);
          }
        }
      }

      const rows = ids.map(id => renderSlot(id, match, limited));
      layout.inputs.get(match.matchId).forEach((source, i) => {
        if (ids[i]) return;
        if (match.isReset) rows[i].textContent = i ? 'Loser of ' + layout.numbers.get('GF-1') : 'If necessary';
        else if (match.bracket === 'finals' && i) rows[i].textContent = 'Winner of Losers Bracket';
        else if (source && !source.winner) rows[i].textContent = 'Loser of ' + layout.numbers.get(source.id);
      });
      card.append(top, ...rows);
      let choosingDQ = false;
      const canReport = playing && !disputed;
      const showWinnerButtons = !building && (admin || canReport);
      const renderActions = () => {
        rows.forEach((row, i) => {
          const id = ids[i];
          row.querySelector('button')?.remove();
          if (!active || event.status !== 'live') return;
          if (!choosingDQ && !showWinnerButtons) return;
          const report = canReport && !choosingDQ;
          const picked = report && mine === id;
          const text = choosingDQ ? 'DQ' : picked ? 'Picked' : 'Won';
          const button = makeButton(text, async () => {
            card.inert = true;
            try {
              if (report) {
                await mutate(`/api/events/${event.id}/matches/${match.matchId}/report`, {
                  body: { winnerId: id, game },
                });
              } else {
                await resolveMatch(event, match, choosingDQ ? 'dq' : 'game', id);
              }
            } catch (error) {
              showMessage(error.message);
              if (error.status === 409) await loadDetail(true);
            } finally {
              card.inert = false;
            }
          });
          button.className = 'event-bracket-slot__action';
          button.classList.toggle('is-dq', choosingDQ);
          if (report) button.setAttribute('aria-pressed', String(picked));
          const name = playerById.get(id).name;
          button.setAttribute('aria-label', choosingDQ ? `Disqualify ${name} from this set` : `${name} won game ${game}`);
          row.append(button);
        });
      };

      if (event.status !== 'open' && (active || match.status === 'done')) {
        rows.forEach((row, i) => {
          if (match.dqId === ids[i]) row.append(el('span', 'DQ', 'event-bracket-slot__dq'));
          if (active || games.length || match.dqId) {
            row.append(el('b', String(games.filter(id => id === ids[i]).length)));
          }
        });
        renderActions();
      }
      if (disputed && playing && !admin) card.append(el('small', 'Waiting for admin review.'));
      if (disputed && admin) {
        const name = id => playerById.get(id)?.name;
        card.append(el('small', `${name(ids[0])} picked ${name(match.p1Pick)} · ${name(ids[1])} picked ${name(match.p2Pick)}`));
      }
      if (canManage) {
        const menu = el('div', null, 'event-match-menu');
        menu.popover = 'auto';
        const more = makeButton('⋯', () => {
          if (choosingDQ) {
            toggleDQ();
            return;
          }
          if (menu.togglePopover()) menu.firstElementChild.focus();
        });
        more.className = 'event-bracket-match__edit atlas-ghost';
        more.setAttribute('aria-label', `Match actions for ${number(match)}`);
        const initialLabel = label.textContent;
        const toggleDQ = () => {
          choosingDQ = !choosingDQ;
          more.textContent = choosingDQ ? 'Cancel' : '⋯';
          more.setAttribute('aria-label', choosingDQ ? 'Cancel' : `Match actions for ${number(match)}`);
          label.textContent = choosingDQ ? 'Disqualify from set' : initialLabel;
          const badge = top.querySelector('.atlas-pill');
          if (badge) badge.hidden = choosingDQ;
          renderActions();
        };
        menu.addEventListener('beforetoggle', e => {
          more.setAttribute('aria-expanded', String(e.newState === 'open'));
          if (e.newState !== 'open') return;
          const rect = more.getBoundingClientRect();
          menu.style.right = Math.max(4, innerWidth - rect.right) + 'px';
          menu.style.top = Math.min(innerHeight - 100, rect.bottom + 3) + 'px';
        });
        const option = (text, action) => menu.append(makeButton(text, () => {
          menu.hidePopover();
          action();
        }));
        if (active) {
          option('Disqualify', toggleDQ);
          if (games.length && !disputed) option('Undo last game', () => resolveMatch(event, match, 'undo'));
        } else {
          option('Reopen match', () => resolveMatch(event, match, 'reopen'));
        }
        top.append(more, menu);
      }
      return card;
    };

    const scroll = el('div', null, 'event-bracket-scroll');
    section.append(scroll);
    for (const columns of [layout.top, layout.bottom]) {
      if (!columns.length) continue;
      const grid = el('div', null, 'event-bracket-rounds');
      const cards = new Map();
      for (const column of columns) {
        const col = el('div', null, 'event-bracket-round');
        const list = el('div', null, 'event-bracket-round__matches');
        if (column.matches.some(m => m.isReset)) col.classList.add('has-reset');
        for (const m of column.matches) {
          const card = renderMatchCard(m);
          cards.set(m.matchId, card);
          list.append(card);
        }
        col.append(el('div', column.title, 'event-bracket-round__title'), list);
        grid.append(col);
      }
      scroll.append(grid);
      connectBracket(grid, cards, layout.inputs);
    }

    if (canEditSeeds) attachBracketSlotDrag(section, event, players);

    return section;
  }

  function renderDetail(data) {
    const { event, players = [], me = null, matches = [], placements = [], championId = null } = data;
    const user = atlasAccount();
    const admin = isAdminUser(user);
    const playerById = new Map(players.map(p => [p.userId, p]));
    const placeById = new Map(placements.map(p => [p.userId, p.place]));

    const panel = el('div', null, 'event-dashboard__event-detail');

    const detailHeader = el('header', null, 'event-dashboard__detail-header');
    const topPills = el('div', null, 'event-dashboard__detail-top');
    const phase = pill(statusLabel(event.status), statusTone(event.status));
    phase.classList.add('event-dashboard__phase');
    phase.dataset.state = event.status;
    topPills.append(phase, pill(event.mode === 'pack' ? `${modeLabel(event.mode)} · ${event.packCount} packs` : modeLabel(event.mode), 'muted'));
    topPills.append(pill(event.status === 'completed' || event.publicDecks ? 'Public' : 'Private', 'muted'));
    if (event.status === 'open' && event.signupsClosed) topPills.append(pill('Signups closed', 'warning'));

    const heading = el('h3', event.title);
    heading.tabIndex = -1;

    const overview = el('div', null, 'event-dashboard__overview');
    overview.append(el('span', `Host: ${event.hostName}`), el('span', `${players.length} / 32 players`));
    if (event.status === 'open' && event.signupClosesAt) {
      overview.append(el('span', `Signups close ${dateText(event.signupClosesAt)}`));
    }
    detailHeader.append(topPills, heading, overview);
    panel.append(detailHeader);

    // Champion banner
    if (event.status === 'completed' && championId) {
      const champBox = el('section', null, 'event-dashboard__champion');
      const champ = playerById.get(championId);
      champBox.append(el('p', `Champion: ${champ?.name || 'Winner'}`, 'event-dashboard__champion-title'));
      if (placements.length) {
        const listWrap = el('ol', null, 'event-dashboard__placements');
        for (const row of placements.slice(0, 6)) {
          const p = playerById.get(row.userId);
          if (!p) continue;
          listWrap.append(el('li', `${ordinal(row.place)} · ${p.name}`));
        }
        champBox.append(listWrap);
      }
      panel.append(champBox);
    }

    // Player action / active match card
    const actionSection = el('section', null, 'event-dashboard__next');
    const copyWrap = el('div', null, 'event-dashboard__next-copy-wrap');
    const actions = el('div', null, 'event-dashboard__player-action atlas-actions');

    if (!user && event.status === 'open') {
      const signIn = el('a', 'Sign in with Discord', 'event-dashboard__sign-in atlas-primary');
      signIn.href = '/api/auth/discord?' + new URLSearchParams({ return: `/events/${event.id}` });
      actions.append(signIn);
    } else if (!me && event.status === 'open') {
      if (!event.signupsClosed) {
        const joinBtn = makeButton('Join tournament', () => mutate(`/api/events/${encodeURIComponent(event.id)}/join`));
        joinBtn.className = 'atlas-primary';
        actions.append(joinBtn);
      }
    } else if (me && event.status === 'open') {
      if (event.mode === 'pack') {
        copyWrap.append(el('p', 'Packs unlock when the tournament starts.', 'event-dashboard__next-copy'));
      } else {
        copyWrap.append(el('p', me.hasDeck ? 'Deck ready' : 'No deck submitted', 'event-dashboard__next-title'));

        const savedMatching = getSavedDecks().filter(d => d?.mode === event.mode && d?.contents);
        if (savedMatching.length) {
          const select = document.createElement('select');
          select.setAttribute('aria-label', 'Choose saved deck');
          savedMatching.forEach((d, index) => {
            const option = el('option', d.name || 'Saved deck');
            option.value = String(index);
            select.append(option);
          });
          const useBtn = makeButton('Use saved deck', async () => {
            const picked = savedMatching[Number(select.value)];
            if (!picked?.contents) return;
            await mutate(`/api/events/${encodeURIComponent(event.id)}/deck`, {
              method: 'PUT',
              body: { deck: picked.contents },
            });
          });
          useBtn.className = me.hasDeck ? 'atlas-ghost' : 'atlas-primary';
          actions.append(select, useBtn);
        }

        if (onBuildDeck) {
          const buildBtn = makeButton(me.hasDeck ? 'Edit in deckbuilder' : 'Build in deckbuilder', () => onBuildDeck({ event, me: { ...me, deck: playerById.get(me.userId)?.deck } }));
          buildBtn.className = me.hasDeck || !savedMatching.length ? 'atlas-primary' : 'atlas-ghost';
          actions.append(buildBtn);
        }
        if (me.hasDeck) {
          const viewMine = makeButton('View my deck', () => openDeckModal(playerById.get(me.userId), event));
          viewMine.className = 'atlas-ghost';
          actions.append(viewMine);
        }
      }

      const leaveBtn = makeButton('Leave', async () => {
        const ok = await confirmDialog({
          title: 'Leave tournament',
          message: `Leave ${event.title}?`,
          confirmLabel: 'Leave',
          danger: true,
        });
        if (ok) await mutate(`/api/events/${encodeURIComponent(event.id)}/leave`);
      });
      leaveBtn.className = 'event-dashboard__withdraw atlas-ghost';
      actions.append(leaveBtn);
    } else if (me && event.status === 'live' && event.mode === 'pack' && !me.hasDeck) {
      copyWrap.append(el('p', `${me.packsOpened}/${event.packCount} packs opened`, 'event-dashboard__next-title'));
      if (onBuildDeck) {
        const openPacksBtn = makeButton(me.packsOpened >= event.packCount ? 'Build deck' : 'Open packs & build deck', () => onBuildDeck({ event, me: { ...me, deck: playerById.get(me.userId)?.deck } }));
        openPacksBtn.className = 'atlas-primary';
        actions.append(openPacksBtn);
      }
    } else if (me && event.status === 'live') {
      const activeMatch = activeMatchFor(matches, me);

      if (!activeMatch) {
        const myPlace = placeById.get(me.userId);
        copyWrap.append(el('p', myPlace ? `Finished ${ordinal(myPlace)}` : 'Waiting for next match', 'event-dashboard__next-title'));
        if (me.hasDeck) {
          const viewMine = makeButton('View my deck', () => openDeckModal(playerById.get(me.userId), event));
          viewMine.className = 'atlas-ghost';
          actions.append(viewMine);
        }
      }
    }

    if (copyWrap.childElementCount || actions.childElementCount) {
      if (copyWrap.childElementCount) actionSection.append(copyWrap);
      if (actions.childElementCount) actionSection.append(actions);
      panel.append(actionSection);
    }

    // Admin controls
    if (admin) {
      const hostBar = el('section', null, 'event-dashboard__host-group');
      const hostControls = el('div', null, 'event-dashboard__host-controls atlas-actions');
      if (event.status === 'open') {
        const startBtn = makeButton('Start tournament', async () => {
          const ok = await waitForSeedSave();
          if (!ok || currentDetail?.event?.status !== 'open') return;
          const currentPlayers = currentDetail?.players || players;
          if (event.mode !== 'pack') {
            const missing = currentPlayers.filter(p => !p.hasDeck);
            if (missing.length) {
              const okConfirm = await confirmDialog({
                title: 'Start without all decks?',
                message: 'These players have not submitted a deck yet:',
                details: missing.map(p => p.name),
                confirmLabel: 'Start anyway',
              });
              if (!okConfirm) return;
            }
          }
          await mutate(`/api/events/${encodeURIComponent(event.id)}/start`);
        }, players.length < 2);
        startBtn.className = 'atlas-primary';

        const shuffleBtn = makeButton('Shuffle seeds', async () => {
          await waitForSeedSave();
          await mutate(
            `/api/events/${encodeURIComponent(event.id)}`,
            { method: 'PATCH', body: { shuffle: true } },
          );
        }, players.length < 2);

        const toggleSetting = (label, key) => makeButton(label, async () => {
          await waitForSeedSave();
          await mutate(`/api/events/${encodeURIComponent(event.id)}`, {
            method: 'PATCH',
            body: { [key]: !event[key] },
          });
        });

        hostControls.append(startBtn, shuffleBtn,
          toggleSetting(event.signupsClosed ? 'Reopen signups' : 'Close signups', 'signupsClosed'));
        if (data.isCreator) {
          hostControls.append(toggleSetting(event.publicDecks ? 'Make decks private' : 'Make decks public', 'publicDecks'));
        }
      }

      const deleteBtn = makeButton('Delete tournament', async () => {
        const ok = await confirmDialog({
          title: 'Delete tournament',
          message: `Delete "${event.title}"? This removes all players, packs, and bracket data.`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await accountRequest(`/api/events/${encodeURIComponent(event.id)}`, { method: 'DELETE' });
        resetSeedSession();
        selectedId = null;
        currentDetail = null;
        lastDetailSig = '';
        history.pushState(null, '', '/events');
        detail.replaceChildren();
        await loadEvents();
      });
      deleteBtn.className = 'is-destructive atlas-danger-ghost';
      hostControls.append(deleteBtn);

      hostBar.append(hostControls);
      panel.append(hostBar);
    }

    // Visual Double Elimination bracket
    const bracketSection = renderBracket(event, matches, players, admin, me);
    if (bracketSection) panel.append(bracketSection);

    // Players & decks roster
    const canEditSeeds = admin && event.status === 'open' && players.length >= 2;
    const roster = el('section', null, 'event-dashboard__roster event-dashboard__section');
    const rosterHeader = el('div', null, 'event-dashboard__roster-header');
    rosterHeader.append(el('h4', `Players · ${players.length}`));
    if (canEditSeeds) {
      rosterHeader.append(el('span', 'Drag to reorder seeds', 'event-dashboard__seed-hint'));
    }
    roster.append(rosterHeader);
    const rosterList = document.createElement('ul');
    for (let i = 0; i < players.length; i += 1) {
      const player = players[i];
      const item = document.createElement('li');
      if (canEditSeeds) {
        item.className = 'event-dashboard__roster-item is-draggable';
        item.dataset.userId = player.userId;
        item.dataset.index = String(i);
        const handle = createGripIcon('event-dashboard__drag-handle');
        handle.title = 'Drag to reorder';
        item.append(handle);
      }
      item.append(el('span', `#${player.seed}`, 'event-dashboard__seed'));
      const nameText = user?.id === player.userId ? `${player.name} (you)` : player.name;
      item.append(el('span', nameText, 'event-dashboard__entrant-name'));

      if (event.status !== 'open') {
        const played = matches.filter(m => [m.player1Id, m.player2Id].includes(player.userId));
        const sets = played.filter(m => m.status === 'done').map(m => m.winnerId);
        const games = played.flatMap(m => m.games ?? []);
        const record = results => {
          const wins = results.filter(id => id === player.userId).length;
          return `${wins}–${results.length - wins}`;
        };
        if (sets.length || games.length) item.append(el('span', `Sets ${record(sets)} · Games ${record(games)}`, 'event-player-record'));
      }
      const place = placeById.get(player.userId);
      if (place) item.append(pill(ordinal(place), place === 1 ? 'success' : 'muted'));

      let deckBadgeText;
      let deckBadgeTone = 'muted';
      if (event.mode === 'pack' && event.status === 'open') {
        deckBadgeText = 'Packs at start';
      } else if (event.mode === 'pack') {
        deckBadgeText = player.hasDeck ? 'Deck locked' : `${player.packsOpened ?? 0}/${event.packCount} packs`;
        deckBadgeTone = player.hasDeck ? 'success' : 'warning';
      } else {
        deckBadgeText = player.hasDeck ? (event.status === 'open' ? 'Deck ready' : 'Deck locked') : 'No deck';
        deckBadgeTone = player.hasDeck ? 'success' : 'warning';
      }
      item.append(pill(deckBadgeText, deckBadgeTone));

      if (player.deck) {
        const viewBtn = makeButton('View deck', () => openDeckModal(player, event));
        viewBtn.className = 'atlas-ghost';
        item.append(viewBtn);
      }

      if (admin && event.status === 'open') {
        const adminRowActions = el('span', null, 'event-dashboard__roster-admin');
        const moveSeed = delta => {
          const nextOrder = reorderSeeds(players.map(p => p.userId), i, i + delta);
          if (nextOrder) commitSeedOrder(event.id, nextOrder);
        };
        const upBtn = makeButton('↑', () => moveSeed(-1), i === 0);
        upBtn.setAttribute('aria-label', `Move ${player.name} up`);
        const downBtn = makeButton('↓', () => moveSeed(1), i === players.length - 1);
        downBtn.setAttribute('aria-label', `Move ${player.name} down`);
        const kickBtn = makeButton('Remove', async () => {
          const ok = await confirmDialog({
            title: `Remove ${player.name}`,
            message: `Remove ${player.name} from ${event.title}?`,
            confirmLabel: 'Remove',
            danger: true,
          });
          if (ok) {
            await waitForSeedSave();
            await mutate(`/api/events/${encodeURIComponent(event.id)}`, {
              method: 'PATCH',
              body: { removeUserId: player.userId },
            });
          }
        });
        kickBtn.className = 'atlas-danger-ghost';
        adminRowActions.append(upBtn, downBtn, kickBtn);
        item.append(adminRowActions);
      }

      rosterList.append(item);
    }
    if (!players.length) rosterList.append(el('li', 'No players yet.'));
    if (canEditSeeds) attachRosterDrag(rosterList, event, players);
    roster.append(rosterList);
    panel.append(roster);

    const scrollParent = root.closest('#atlas-page');
    const savedScrollTop = scrollParent ? scrollParent.scrollTop : null;
    const savedBracketScrolls = [...detail.querySelectorAll('.event-bracket-scroll')].map(node => node.scrollLeft);

    detail.replaceChildren(panel);

    const nextBracketScrolls = detail.querySelectorAll('.event-bracket-scroll');
    savedBracketScrolls.forEach((left, idx) => {
      if (nextBracketScrolls[idx]) nextBracketScrolls[idx].scrollLeft = left;
    });
    if (scrollParent && savedScrollTop !== null) {
      scrollParent.scrollTop = savedScrollTop;
    }
  }

  function createForm(dialog) {
    const form = document.createElement('form');
    form.className = 'event-dashboard__create';

    const heading = el('div', null, 'atlas-dialog-heading');
    heading.append(el('h2', 'Create tournament'));
    const closeX = makeButton('×', () => dialog.close());
    closeX.className = 'atlas-modal-x';
    closeX.setAttribute('aria-label', 'Close');
    heading.append(closeX);
    form.append(heading);

    const titleInput = document.createElement('input');
    titleInput.required = true;
    titleInput.maxLength = 80;
    titleInput.setAttribute('aria-label', 'Title');
    const titleField = el('label', 'Title');
    titleField.append(titleInput);

    const modeSelect = document.createElement('select');
    modeSelect.setAttribute('aria-label', 'Mode');
    for (const item of MODE_DETAILS) {
      const option = el('option', item.name);
      option.value = item.id;
      modeSelect.append(option);
    }
    const modeField = el('label', 'Mode');
    modeField.append(modeSelect);

    const packsInput = document.createElement('input');
    packsInput.type = 'number';
    packsInput.min = '1';
    packsInput.max = '12';
    packsInput.value = '6';
    packsInput.setAttribute('aria-label', 'Packs per player');
    const packsField = el('label', 'Packs per player');
    packsField.append(packsInput);
    packsField.hidden = true;
    modeSelect.addEventListener('change', () => {
      packsField.hidden = modeSelect.value !== 'pack';
    });

    const visibility = document.createElement('select');
    visibility.append(new Option('Private', 'private'), new Option('Public', 'public'));
    const visibilityField = el('label', 'Deck visibility');
    visibilityField.append(visibility);

    const closeInput = document.createElement('input');
    closeInput.type = 'datetime-local';
    closeInput.setAttribute('aria-label', 'Signups close (optional)');
    const closeField = el('label', 'Signups close (optional)');
    closeField.append(closeInput);

    const presets = el('div', null, 'event-dashboard__presets');
    for (const [txt, hours] of [['Tomorrow', 24], ['In 3 days', 72]]) {
      const chip = makeButton(txt, () => {
        closeInput.value = toDatetimeLocal(Date.now() + hours * 3600000);
      });
      chip.className = 'atlas-chip';
      presets.append(chip);
    }
    const clearChip = makeButton('Clear', () => { closeInput.value = ''; });
    clearChip.className = 'atlas-chip';
    presets.append(clearChip);

    const status = el('p', '', 'event-dashboard__form-status');
    const actions = el('div', null, 'atlas-actions');
    const cancelBtn = makeButton('Cancel', () => dialog.close());
    cancelBtn.className = 'atlas-ghost';
    const submitBtn = el('button', 'Create tournament', 'atlas-primary');
    submitBtn.type = 'submit';
    actions.append(cancelBtn, submitBtn);

    form.append(titleField, modeField, packsField, visibilityField, closeField, presets, status, actions);

    form.addEventListener('submit', async evt => {
      evt.preventDefault();
      if (!form.reportValidity()) return;
      let signupClosesAt = null;
      if (closeInput.value) {
        signupClosesAt = Math.floor(new Date(closeInput.value).getTime() / 1000);
        if (!Number.isSafeInteger(signupClosesAt) || signupClosesAt <= Math.floor(Date.now() / 1000)) {
          status.textContent = 'Close time must be in the future.';
          return;
        }
      }
      submitBtn.disabled = true;
      status.textContent = '';
      try {
        const body = {
          title: titleInput.value.trim(),
          mode: modeSelect.value,
          publicDecks: visibility.value === 'public',
          ...(modeSelect.value === 'pack' ? { packCount: Number(packsInput.value) } : {}),
          signupClosesAt,
        };
        const payload = await accountRequest('/api/events', { method: 'POST', body });
        dialog.close();
        if (payload?.event?.id) {
          resetSeedSession();
          selectedId = payload.event.id;
          history.pushState({ atlasEvent: selectedId }, '', `/events/${selectedId}`);
          lastDetailSig = '';
          applyDetail(payload);
        }
        await loadEvents();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        submitBtn.disabled = false;
      }
    });

    return {
      form,
      reset: () => {
        titleInput.value = '';
        modeSelect.value = 'normal';
        packsInput.value = '6';
        packsField.hidden = true;
        closeInput.value = '';
        status.textContent = '';
      },
    };
  }

  function renderCreate() {
    toolbar.querySelector('.event-dashboard__create-controls')?.remove();
    if (!isAdminUser(atlasAccount())) return;
    const controls = el('div', null, 'event-dashboard__create-controls');
    const dialog = el('dialog', null, 'atlas-dialog event-dashboard__create-dialog');
    dialog.setAttribute('aria-label', 'Create tournament');
    const { form, reset } = createForm(dialog);
    dialog.append(form);
    dialog.addEventListener('click', evt => { if (evt.target === dialog) dialog.close(); });
    const createBtn = makeButton('Create tournament', () => {
      reset();
      dialog.showModal();
    });
    createBtn.className = 'atlas-primary';
    controls.append(createBtn, dialog);
    toolbar.append(controls);
  }

  function activeMatchFor(matches, me) {
    return me && matches.find(m =>
      ['ready', 'disputed'].includes(m.status) && (m.player1Id === me.userId || m.player2Id === me.userId));
  }

  function pollDelay() {
    const { event, matches = [], me } = currentDetail ?? {};
    if (event?.status !== 'live') return 15000;
    const match = activeMatchFor(matches, me);
    if (!match) return 15000;
    const pick = match.player1Id === me.userId ? match.p1Pick : match.p2Pick;
    return match.status === 'ready' && pick ? 2000 : 5000;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (stopped || document.hidden || !selectedId) return;
    if (currentDetail?.event.id === selectedId && currentDetail.event.status === 'completed') return;
    pollTimer = setTimeout(async () => {
      await loadDetail(false);
      schedulePoll();
    }, pollDelay());
  }

  document.addEventListener('visibilitychange', () => {
    schedulePoll();
    if (!document.hidden && selectedId) {
      loadEvents();
      loadDetail(false);
    }
  }, { signal: lifecycle.signal });

  document.addEventListener('atlas-account-change', () => {
    resetSeedSession();
    renderCreate();
    loadEvents();
    if (selectedId) loadDetail(true);
  }, { signal: lifecycle.signal });

  window.addEventListener('popstate', () => {
    resetSeedSession();
    selectedId = pathEventId();
    lastDetailSig = '';
    if (selectedId) loadDetail(true);
    else detail.replaceChildren();
  }, { signal: lifecycle.signal });

  renderCreate();
  loadEvents();
  if (selectedId) loadDetail(true);
  schedulePoll();

  return {
    refresh: async () => {
      await waitForSeedSave();
      await loadEvents();
      await loadDetail(true);
    },
    destroy() {
      stopped = true;
      cancelActiveDrag();
      pendingSeedOrder = null;
      deferredServerDetail = null;
      needsReloadAfterDrag = false;
      lifecycle.abort();
      clearTimeout(pollTimer);
      layout.remove();
    },
  };
}

// Draw only winner advances within this grid. Loser drops use numbered labels.
function connectBracket(grid, cards, inputs) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  svg.append(path);
  grid.append(svg);
  const observer = new ResizeObserver(() => {
    if (!grid.isConnected) return observer.disconnect();
    const segments = [];
    for (const [id, target] of cards) {
      for (const source of inputs.get(id)) {
        const from = source?.winner && cards.get(source.id);
        if (!from) continue;
        const x = from.offsetLeft + from.offsetWidth;
        const end = target.offsetLeft;
        const y = from.offsetTop + from.offsetHeight / 2;
        const to = target.offsetTop + target.offsetHeight / 2;
        segments.push(`M${x} ${y} H${(x + end) / 2} V${to} H${end}`);
      }
    }
    path.setAttribute('d', segments.join(' '));
  });
  observer.observe(grid);
  for (const card of cards.values()) observer.observe(card);
}
