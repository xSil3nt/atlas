import './style.css';
import { PackScene, nextPackFrom } from './scene.js';
import { catalogFrom, makePack, cardUrl, CATALOG_URL, repoUrl } from './pack.js';
import { preloadCards } from './textures.js';
import { RARITY_RANK } from '../../shared/card-sort.js';
import { fallbackCardName } from '../../shared/dom.js';
import { identity } from '../../shared/inventory.js';

const RARITY_ORDER = ['Ingenious', 'Exceptional', 'Peculiar', 'Common'];

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[ch]));

export function mountPacks(root, sharedCatalog, onAcquire = () => {}, canOpen = () => true, attachPreview = () => {}, options = {}) {
  const $ = selector => root.querySelector(selector);
  root.innerHTML = `
    <section class="pack-stage" aria-label="Pack opener">
      <div id="scene"></div>
      <div id="pack-progress" class="pack-progress" hidden></div>
      <div id="error" role="alert" hidden></div>
      <section id="results" aria-labelledby="pack-results-title" hidden>
        <div class="results-header">
          <div class="results-title-group">
            <h2 id="pack-results-title">Pack results</h2>
            <span id="results-progress" class="pack-progress" hidden></span>
            <div id="results-view-toggle" class="atlas-segmented results-view-toggle" role="group" aria-label="Results view" hidden>
              <button type="button" data-view="pool" aria-pressed="true">Full pool</button>
              <button type="button" data-view="pack" aria-pressed="false">Last pack</button>
            </div>
          </div>
          <div class="results-actions">
            <button id="results-quick-open" type="button" class="results-secondary" hidden></button>
            <button id="primary" type="button" hidden disabled>Next pack <span aria-hidden="true">→</span></button>
            <button id="results-copy-pool" type="button" class="results-secondary" hidden>Copy pool</button>
            <button id="results-build-deck" type="button" class="results-primary" hidden>Build deck →</button>
          </div>
        </div>
        <div id="results-rarity-summary" class="results-rarity-summary" hidden></div>
        <div id="result-grid" class="card-grid"></div>
      </section>
      <div class="actions">
        <button id="reveal-all" class="text-button" hidden>Skip</button>
        <button id="quick-open" class="text-button" hidden></button>
      </div>
      <div id="announcement" class="sr-only" aria-live="polite"></div>
    </section>
  `;

  const granted = new WeakSet();
  let getNextPack = options?.getNextPack || null;
  let getProgress = options?.getProgress || null;
  let getPool = options?.getPool || null;
  let onBuildDeck = options?.onBuildDeck || null;
  let onCopyPool = options?.onCopyPool || null;

  let engine;
  let catalog = [];
  let catalogByPath = new Map();
  let draft;
  let active = true;
  let pausedAt;
  let generation = 0;
  let bulkOpening = false;
  let summaryView = 'pool';
  let lastPhase = 'loading';

  function progressState() {
    const info = getProgress?.();
    if (!info || !Number.isFinite(info.total) || info.total <= 0) return null;
    const opened = Math.max(0, Number(info.opened || 0));
    const total = Math.max(1, Number(info.total));
    const current = getNextPack
      ? Math.max(1, Math.min(total, opened))
      : (engine?.pack && granted.has(engine.pack) ? Math.max(1, Math.min(total, opened)) : Math.min(total, opened + 1));
    const remaining = Math.max(0, total - opened);
    return { opened, total, current, remaining };
  }

  function resolvePoolCards() {
    const poolInfo = getPool?.();
    const inv = poolInfo?.inventory || {};
    const externalMap = poolInfo?.cardsByPath;
    const entries = [];
    for (const [rawPath, rawCount] of Object.entries(inv)) {
      const count = Number(rawCount || 0);
      if (count <= 0) continue;
      const path = identity({ path: rawPath });
      const card = externalMap?.get(path) || catalogByPath.get(path) || {
        path,
        name: fallbackCardName(path),
        rarity: 'Common',
      };
      entries.push({ ...card, path, count });
    }
    entries.sort((a, b) =>
      ((RARITY_RANK[b.rarity] ?? -1) - (RARITY_RANK[a.rarity] ?? -1))
      || (b.count - a.count)
      || (a.name ?? '').localeCompare(b.name ?? ''),
    );
    return entries;
  }

  function tile(card, count = null) {
    const badge = count && count > 1 ? `<span class="result-qty">×${count}</span>` : '';
    const sub = count && count > 1 ? `${escapeHtml(card.rarity)} · ×${count}` : escapeHtml(card.rarity);
    return `<div class="result-card" data-rarity="${escapeHtml(card.rarity)}">`
      + `<div class="result-art-wrap"><img src="${escapeHtml(cardUrl(card))}" alt="${escapeHtml(card.name)}" loading="lazy">${badge}</div>`
      + `<span class="card-name">${escapeHtml(card.name)}</span>`
      + `<span>${sub}</span></div>`;
  }

  function renderPackResults() {
    const pack = engine?.pack || [];
    $('#results-rarity-summary').hidden = true;
    $('#result-grid').innerHTML = pack.map(card => tile(card)).join('');
    $('#result-grid').querySelectorAll('.result-card').forEach((slot, index) => {
      const card = pack[index];
      attachPreview(slot, { ...card, url: cardUrl(card) });
    });
  }

  function renderPoolResults() {
    const entries = resolvePoolCards();
    const totalCount = entries.reduce((sum, item) => sum + item.count, 0);
    const byRarity = Object.fromEntries(RARITY_ORDER.map(r => [r, 0]));
    for (const item of entries) {
      if (item.rarity in byRarity) byRarity[item.rarity] += item.count;
    }

    const summaryEl = $('#results-rarity-summary');
    summaryEl.innerHTML = RARITY_ORDER
      .filter(r => byRarity[r] > 0)
      .map(r => `<span class="rarity-chip" data-rarity="${r}">${r}: ${byRarity[r]}</span>`)
      .join('');
    summaryEl.hidden = !summaryEl.childElementCount;

    $('#result-grid').innerHTML = entries.map(card => tile(card, card.count)).join('');
    $('#result-grid').querySelectorAll('.result-card').forEach((slot, index) => {
      const card = entries[index];
      attachPreview(slot, { ...card, url: cardUrl(card) });
    });

    const poolBtn = $('#results-view-toggle [data-view="pool"]');
    if (poolBtn) poolBtn.textContent = `Full pool (${totalCount})`;
  }

  function renderSummaryView() {
    const poolComplete = !canOpen();
    const hasPack = Boolean(engine?.pack?.length);
    const showPool = poolComplete && (summaryView === 'pool' || !hasPack);

    const viewToggle = $('#results-view-toggle');
    viewToggle.hidden = !(poolComplete && hasPack);
    if (!viewToggle.hidden) {
      for (const btn of viewToggle.querySelectorAll('button')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.view === (showPool ? 'pool' : 'pack')));
      }
      const packBtn = viewToggle.querySelector('[data-view="pack"]');
      if (packBtn) packBtn.textContent = `Last pack (${engine.pack.length})`;
    }

    $('#pack-results-title').textContent = showPool ? 'Opened pool' : 'Pack results';
    $('#results-copy-pool').hidden = !(poolComplete && onCopyPool);
    $('#results-build-deck').hidden = !(poolComplete && onBuildDeck);

    if (showPool) renderPoolResults();
    else renderPackResults();
  }

  function updateProgressAndQuickOpen(phase) {
    const prog = progressState();
    const stagePill = $('#pack-progress');
    const resultsPill = $('#results-progress');
    const stageQuickBtn = $('#quick-open');
    const resultsQuickBtn = $('#results-quick-open');

    if (!prog) {
      stagePill.hidden = true;
      resultsPill.hidden = true;
      stageQuickBtn.hidden = true;
      resultsQuickBtn.hidden = true;
      return;
    }

    const label = `Pack ${prog.current} of ${prog.total}`;
    stagePill.textContent = label;
    resultsPill.textContent = label;
    const onStage = !['loading', 'summary'].includes(phase);
    stagePill.hidden = !onStage;
    resultsPill.hidden = phase !== 'summary';

    const canQuickOnStage = (phase === 'sealed' && (canOpen() || (getNextPack && prog.remaining === 0)))
      || (phase === 'browsing' && canOpen());
    stageQuickBtn.hidden = !canQuickOnStage;
    if (!stageQuickBtn.hidden) {
      stageQuickBtn.disabled = bulkOpening;
      if (!bulkOpening) {
        stageQuickBtn.textContent = prog.remaining > 1 ? `Open remaining (${prog.remaining})` : 'Quick open';
      }
    }

    const canQuickOnSummary = phase === 'summary' && canOpen();
    resultsQuickBtn.hidden = !canQuickOnSummary;
    if (!resultsQuickBtn.hidden) {
      resultsQuickBtn.disabled = bulkOpening;
      if (!bulkOpening) {
        resultsQuickBtn.textContent = prog.remaining > 1 ? `Open remaining (${prog.remaining})` : 'Quick open last';
      }
    }
  }

  function updateState({ phase, index, total }) {
    lastPhase = phase;
    document.body.dataset.phase = phase;
    if (phase === 'sealed') {
      summaryView = 'pool';
      $('#result-grid').replaceChildren();
    }
    const browsing = phase === 'browsing';
    const summary = phase === 'summary';
    if ((browsing || summary) && engine?.pack && !granted.has(engine.pack)) {
      granted.add(engine.pack);
      onAcquire(engine.pack);
    }
    $('#primary').disabled = !summary || !canOpen() || bulkOpening;
    $('#primary').hidden = !summary || !canOpen();
    $('#reveal-all').hidden = !browsing || bulkOpening;
    $('#results').hidden = !summary;
    $('#scene').hidden = summary;

    updateProgressAndQuickOpen(phase);

    const card = engine?.pack?.[index] || draft?.[index];
    if (phase === 'sealed') $('#announcement').textContent = 'New pack ready. Drag the top seal to open.';
    if (browsing) $('#announcement').textContent = `${card?.name}. ${card?.rarity || ''}. Card ${index + 1} of ${total}.`;
    if (summary) {
      renderSummaryView();
      $('#announcement').textContent = !canOpen()
        ? 'All packs opened. Review your pool or click Build deck to start building.'
        : 'Pack complete. Hold Z or Alt over a card to preview, or long press on touch.';
    }
  }

  function showError(message) {
    $('#error').hidden = false;
    $('#error').textContent = message;
    $('#primary').disabled = true;
  }

  async function openRemaining() {
    if (bulkOpening || !engine) return;
    const session = generation;
    let failed = false;
    bulkOpening = true;
    summaryView = 'pool';
    updateProgressAndQuickOpen(lastPhase);
    $('#primary').disabled = true;
    $('#reveal-all').hidden = true;

    try {
      if (engine.pack && !granted.has(engine.pack)) {
        granted.add(engine.pack);
        onAcquire(engine.pack);
      }

      while (canOpen()) {
        if (session !== generation) return;
        const prog = progressState();
        const statusText = prog ? `Opening ${Math.min(prog.total, prog.opened + 1)} of ${prog.total}…` : 'Opening…';
        $('#quick-open').textContent = statusText;
        $('#results-quick-open').textContent = statusText;

        if (getNextPack) {
          const next = await getNextPack();
          if (session !== generation) return;
          engine.pack = next;
          granted.add(next);
          onAcquire(next);
        } else {
          const next = makePack(catalog);
          engine.pack = next;
          granted.add(next);
          onAcquire(next);
        }
      }
    } catch (error) {
      failed = true;
      if (session !== generation) return;
      showError(error?.message || 'Could not open remaining packs.');
    } finally {
      bulkOpening = false;
      if (session === generation && engine) {
        if (failed) {
          $('#primary').disabled = lastPhase !== 'summary' || !canOpen();
          $('#reveal-all').hidden = lastPhase !== 'browsing';
          updateProgressAndQuickOpen(lastPhase);
        } else {
          engine.cancelDrag();
          engine.summary();
        }
      }
    }
  }

  async function ensureCatalog() {
    if (catalog.length) return catalog;
    let metadata = await sharedCatalog;
    if (!metadata) {
      const response = await fetch(CATALOG_URL, { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('Could not load cards. Reload to try again.');
      metadata = await response.json();
    }
    catalog = catalogFrom(metadata);
    catalogByPath = new Map(catalog.map(card => [identity(card), card]));
    return catalog;
  }

  async function start() {
    const session = ++generation;
    try {
      if (getNextPack) {
        await ensureCatalog().catch(() => {});
        draft = await nextPackFrom({ getNextPack });
        if (session !== generation) return;
        await preloadCards(draft);
        if (session !== generation) return;
        engine = new PackScene($('#scene'), {
          canOpen,
          initialPack: draft,
          getNextPack,
          onState: next => { if (session === generation) updateState(next); },
          onError: message => { if (session === generation) showError(message); },
        });
      } else {
        await ensureCatalog();
        if (session !== generation) return;
        draft = makePack(catalog);
        await preloadCards(draft);
        if (session !== generation) return;
        engine = new PackScene($('#scene'), {
          canOpen,
          makePack: fresh => (fresh ? (draft = makePack(catalog)) : draft),
          onState: next => { if (session === generation) updateState(next); },
          onError: message => { if (session === generation) showError(message); },
        });
      }
      if (!active) {
        pausedAt = performance.now();
        engine.renderer.setAnimationLoop(null);
      }
    } catch (error) {
      if (session !== generation) return;
      console.error(error);
      showError(error.message || 'The scene needs WebGL 2. Enable browser graphics acceleration and reload.');
    }
  }

  $('#primary').onclick = () => engine?.primary();
  $('#reveal-all').onclick = () => engine?.revealAll();
  $('#quick-open').onclick = () => openRemaining();
  $('#results-quick-open').onclick = () => openRemaining();
  $('#results-build-deck').onclick = () => onBuildDeck?.();
  $('#results-copy-pool').onclick = () => onCopyPool?.();
  $('#results-view-toggle').addEventListener('click', event => {
    const btn = event.target.closest('button[data-view]');
    if (!btn || summaryView === btn.dataset.view) return;
    summaryView = btn.dataset.view;
    renderSummaryView();
  });

  root.addEventListener('error', event => {
    if (event.target.tagName !== 'IMG' || event.target.dataset.failed) return;
    event.target.dataset.failed = 'true';
    event.target.alt = `${event.target.alt} (artwork unavailable)`;
    event.target.src = repoUrl('mainback.png');
  }, true);
  document.addEventListener('keydown', event => {
    if (!active || event.repeat || ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName)) return;
    if (event.code === 'Space' || event.code === 'ArrowRight') {
      event.preventDefault();
      engine?.primary();
    }
  });

  start();
  window.addEventListener('pagehide', () => engine?.dispose(), { once: true });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  if (import.meta.hot) import.meta.hot.dispose(() => engine?.dispose());

  return {
    restart(nextOptions) {
      if (nextOptions && 'getNextPack' in nextOptions) getNextPack = nextOptions.getNextPack || null;
      if (nextOptions && 'getProgress' in nextOptions) getProgress = nextOptions.getProgress || null;
      if (nextOptions && 'getPool' in nextOptions) getPool = nextOptions.getPool || null;
      if (nextOptions && 'onBuildDeck' in nextOptions) onBuildDeck = nextOptions.onBuildDeck || null;
      if (nextOptions && 'onCopyPool' in nextOptions) onCopyPool = nextOptions.onCopyPool || null;
      // Discard the old scene so an in-flight tear or advance cannot regrant cleared cards.
      generation++;
      bulkOpening = false;
      summaryView = 'pool';
      engine?.cancelDrag();
      engine?.dispose();
      engine = null;
      $('#scene').replaceChildren();
      $('#result-grid').replaceChildren();
      $('#error').hidden = true;
      updateState({ phase: 'loading', index: 0, total: 12 });
      return start();
    },
    setActive(value) {
      if (active === value) return;
      active = value;
      if (!engine) return;
      engine.cancelDrag();
      if (!active) {
        pausedAt = performance.now();
        engine.renderer.setAnimationLoop(null);
      } else {
        const gap = performance.now() - (pausedAt || performance.now());
        engine.jobs.forEach(job => { job.start += gap; });
        engine.cards.forEach(card => { if (card.userData.revealedAt) card.userData.revealedAt += gap; });
        engine.last = performance.now();
        engine.resize();
        engine.renderer.setAnimationLoop(engine.frame);
      }
    },
  };
}
