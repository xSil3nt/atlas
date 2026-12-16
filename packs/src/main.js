import './style.css';
import { PackScene, nextPackFrom } from './scene.js';
import { catalogFrom, makePack, cardUrl, CATALOG_URL, repoUrl } from './pack.js';
import { preloadCards } from './textures.js';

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
      <div id="error" role="alert" hidden></div>
      <section id="results" aria-labelledby="pack-results-title" hidden>
        <div class="results-header">
          <h2 id="pack-results-title">Pack results</h2>
          <button id="primary" type="button" hidden disabled>Next pack <span aria-hidden="true">→</span></button>
        </div>
        <div id="result-grid" class="card-grid"></div>
      </section>
      <div class="actions"><button id="reveal-all" class="text-button" hidden>Skip</button></div>
      <div id="announcement" class="sr-only" aria-live="polite"></div>
    </section>
  `;

  const granted = new WeakSet();
  let getNextPack = options?.getNextPack || null;
  let engine;
  let catalog = [];
  let draft;
  let active = true;
  let pausedAt;
  let generation = 0;

  function tile(card) {
    return `<div class="result-card" data-rarity="${escapeHtml(card.rarity)}">`
      + `<img src="${escapeHtml(cardUrl(card))}" alt="${escapeHtml(card.name)}" loading="lazy">`
      + `<span class="card-name">${escapeHtml(card.name)}</span>`
      + `<span>${escapeHtml(card.rarity)}</span></div>`;
  }

  function renderResults() {
    $('#result-grid').innerHTML = engine.pack.map(card => tile(card)).join('');
    $('#result-grid').querySelectorAll('.result-card').forEach((slot, index) => {
      const card = engine.pack[index];
      attachPreview(slot, { ...card, url: cardUrl(card) });
    });
  }

  function updateState({ phase, index, total }) {
    document.body.dataset.phase = phase;
    if (phase === 'sealed') $('#result-grid').replaceChildren();
    const browsing = phase === 'browsing';
    const summary = phase === 'summary';
    if ((browsing || summary) && engine?.pack && !granted.has(engine.pack)) {
      granted.add(engine.pack);
      onAcquire(engine.pack);
    }
    $('#primary').disabled = !summary || !canOpen();
    $('#primary').hidden = !summary || !canOpen();
    $('#reveal-all').hidden = !browsing;
    $('#results').hidden = !summary;
    $('#scene').hidden = summary;

    const card = engine?.pack?.[index] || draft?.[index];
    if (phase === 'sealed') $('#announcement').textContent = 'New pack ready. Drag the top seal to open.';
    if (browsing) $('#announcement').textContent = `${card?.name}. ${card?.rarity || ''}. Card ${index + 1} of ${total}.`;
    if (summary) {
      renderResults();
      $('#announcement').textContent = 'Pack complete. Hold Z or Alt over a card to preview, or long press on touch.';
    }
  }

  function showError(message) {
    $('#error').hidden = false;
    $('#error').textContent = message;
    $('#primary').disabled = true;
  }

  async function start() {
    const session = ++generation;
    try {
      if (getNextPack) {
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
        let metadata = await sharedCatalog;
        if (!metadata) {
          const response = await fetch(CATALOG_URL, { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw new Error('Could not load cards. Reload to try again.');
          metadata = await response.json();
        }
        if (session !== generation) return;
        catalog = catalogFrom(metadata);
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
      if (nextOptions && 'getNextPack' in nextOptions) {
        getNextPack = nextOptions.getNextPack || null;
      }
      // Discard the old scene so an in-flight tear or advance cannot regrant cleared cards.
      generation++;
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
