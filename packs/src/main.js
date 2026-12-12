import './style.css';
import { PackScene } from './scene.js';
import { catalogFrom, makePack, cardUrl, CATALOG_URL, repoUrl } from './pack.js';
import { preloadCards } from './textures.js';
export function mountPacks(root, sharedCatalog, onAcquire = () => {}, canOpen = () => true, attachPreview = () => {}) {
const $ = s => root.querySelector(s);
const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
root.innerHTML = `
<section class="pack-stage" aria-label="Pack opener"><div id="scene"></div><div id="error" role="alert" hidden></div>
<section id="results" aria-labelledby="pack-results-title" hidden><div class="results-header"><h2 id="pack-results-title">Pack results</h2><button id="primary" type="button" hidden disabled>Next pack <span aria-hidden="true">→</span></button></div><div id="result-grid" class="card-grid"></div></section>
<div class="actions"><button id="reveal-all" class="text-button" hidden>Skip</button></div>
<div id="announcement" class="sr-only" aria-live="polite"></div></section>
`;
const granted = new WeakSet();
let engine, catalog = [], draft, active = true, pausedAt, generation = 0;
function image(c,extra='') { return `<img src="${escape(cardUrl(c))}" alt="${escape(c.name)}" ${extra}>`; }
function tile(c) { return `<div class="result-card" data-rarity="${escape(c.rarity)}">${image(c,'loading="lazy"')}<span class="card-name">${escape(c.name)}</span><span>${escape(c.rarity)}</span></div>`; }
function results() {
  $('#result-grid').innerHTML=engine.pack.map(c=>tile(c)).join('');
  $('#result-grid').querySelectorAll('.result-card').forEach((slot, index) => {
    const card = engine.pack[index];
    attachPreview(slot, { ...card, url: cardUrl(card) });
  });
}

function state({phase,index,total}) {
  document.body.dataset.phase=phase;
  if(phase==='sealed') $('#result-grid').replaceChildren();
  const browsing=phase==='browsing', summary=phase==='summary';
  if ((browsing || summary) && engine?.pack && !granted.has(engine.pack)) {
    granted.add(engine.pack);
    onAcquire(engine.pack);
  }
  $('#primary').disabled=!summary || !canOpen();
  $('#primary').hidden=!summary || !canOpen();
  $('#reveal-all').hidden=!browsing;
  $('#results').hidden=!summary; $('#scene').hidden=summary;
  const c=engine?.pack?.[index] || draft?.[index];
  if(phase==='sealed') $('#announcement').textContent='New pack ready. Drag the top seal to open.';
  if(browsing) $('#announcement').textContent=`${c?.name}. ${c?.rarity || ''}. Card ${index+1} of ${total}.`;
  if(summary) { results(); $('#announcement').textContent='Pack complete. Hold Z or Alt over a card to preview, or long press on touch.'; }
}
function showError(message) { $('#error').hidden=false; $('#error').textContent=message; $('#primary').disabled=true; }
async function start() {
  const session = ++generation;
  try {
    let metadata = await sharedCatalog;
    if(!metadata) {
      const response=await fetch(CATALOG_URL, { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
      if(!response.ok) throw Error('The cards repo could not be reached. Check your connection and reload.');
      metadata=await response.json();
    }
    if (session !== generation) return;
    catalog=catalogFrom(metadata);
    draft=makePack(catalog);
    await preloadCards(draft);
    if (session !== generation) return;
    engine=new PackScene($('#scene'),{
      canOpen,
      makePack: fresh => fresh ? (draft=makePack(catalog)) : draft,
      onState: next => { if (session === generation) state(next); },
      onError: message => { if (session === generation) showError(message); },
    });
    if(!active) { pausedAt=performance.now(); engine.renderer.setAnimationLoop(null); }
  } catch(e) { if (session !== generation) return; console.error(e); showError(e.message || 'The scene needs WebGL 2. Enable browser graphics acceleration and reload.'); }
}
$('#primary').onclick=()=>engine?.primary();
$('#reveal-all').onclick=()=>engine?.revealAll();
root.addEventListener('error',e=>{
  if(e.target.tagName!=='IMG' || e.target.dataset.failed) return;
  e.target.dataset.failed='true';
  e.target.alt=`${e.target.alt} — artwork unavailable`;
  e.target.src=repoUrl('mainback.png');
},true);
document.addEventListener('keydown',e=>{
  if(!active || e.repeat || ['INPUT','SELECT','TEXTAREA','BUTTON'].includes(document.activeElement.tagName))return;
  if(['Space','ArrowRight'].includes(e.code)){e.preventDefault();engine?.primary();}
});
start();
window.addEventListener('pagehide',()=>engine?.dispose(),{once:true});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
if(import.meta.hot)import.meta.hot.dispose(()=>engine?.dispose());
return {restart() {
  // Discard the old scene so an in-flight tear or advance cannot regrant cleared cards.
  generation++;
  engine?.cancelDrag(); engine?.dispose(); engine = null;
  $('#scene').replaceChildren();
  $('#result-grid').replaceChildren(); $('#error').hidden = true;
  state({phase:'loading', index:0, total:12});
  return start();
}, setActive(value) {
  if(active===value)return;
  active=value;
  if(!engine)return;
  engine.cancelDrag();
  if(!active) { pausedAt=performance.now(); engine.renderer.setAnimationLoop(null); }
  else {
    const gap=performance.now()-(pausedAt||performance.now());
    engine.jobs.forEach(job=>job.start+=gap);
    engine.cards.forEach(card=>{if(card.userData.revealedAt)card.userData.revealedAt+=gap;});
    engine.last=performance.now();engine.resize();engine.renderer.setAnimationLoop(engine.frame);
  }
}};
}

/** Mount the same 3D opener around server-issued event packs, without casual grants. */
export function mountEventPacks(root, initialPack, getNextPack, { canOpen = () => true, attachPreview = () => {} } = {}) {
  if (!root || !Array.isArray(initialPack) || typeof getNextPack !== 'function') throw new TypeError('An opened event pack and a next-pack function are required.');
  const $ = selector => root.querySelector(selector);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  root.innerHTML = `<section class="pack-stage event-pack-stage" aria-label="Event pack opener"><div id="scene"></div><div id="error" role="alert" hidden></div>
    <section id="results" aria-labelledby="event-pack-results-title" hidden><div class="results-header"><h2 id="event-pack-results-title">Event pack results</h2><button id="primary" type="button" hidden disabled>Next pack <span aria-hidden="true">→</span></button></div><div id="result-grid" class="card-grid"></div></section>
    <div class="actions"><button id="reveal-all" class="text-button" hidden>Skip</button></div><div id="announcement" class="sr-only" aria-live="polite"></div></section>`;
  let engine;
  let disposed = false;
  const resultGrid = () => $('#result-grid');
  function tile(card) {
    return `<div class="result-card" data-rarity="${escape(card.rarity)}"><img src="${escape(cardUrl(card))}" alt="${escape(card.name)}" loading="lazy"><span class="card-name">${escape(card.name)}</span><span>${escape(card.rarity)}</span></div>`;
  }
  function showResults() {
    resultGrid().innerHTML = engine.pack.map(tile).join('');
    resultGrid().querySelectorAll('.result-card').forEach((slot, index) => attachPreview(slot, {
      ...engine.pack[index], url: cardUrl(engine.pack[index]),
    }));
  }
  function onState({ phase, index, total }) {
    if (disposed) return;
    root.dataset.phase = phase;
    const summary = phase === 'summary';
    $('#primary').disabled = !summary || !canOpen();
    $('#primary').hidden = !summary || !canOpen();
    $('#reveal-all').hidden = phase !== 'browsing';
    $('#results').hidden = !summary;
    $('#scene').hidden = summary;
    const card = engine?.pack?.[index];
    if (phase === 'browsing') $('#announcement').textContent = `${card?.name || 'Card'}. ${card?.rarity || ''}. Card ${index + 1} of ${total}.`;
    if (phase === 'summary') { showResults(); $('#announcement').textContent = 'Event pack complete. Hold Z or Alt over a card to preview, or long press on touch.'; }
  }
  function showError(message) {
    $('#error').hidden = false;
    $('#error').textContent = message;
    $('#primary').disabled = true;
  }
  const init = async () => {
    try {
      if (initialPack.length !== 12) throw new Error('The event pack could not be displayed. Use the card list instead.');
      await preloadCards(initialPack);
      if (disposed) return;
      engine = new PackScene($('#scene'), {
        initialPack,
        makePack: () => initialPack,
        getNextPack,
        canOpen,
        onState,
        onError: showError,
      });
    } catch (error) {
      showError(error.message || 'The 3D renderer is unavailable. Use the card list instead.');
    }
  };
  const onKey = event => {
    if (disposed || event.repeat || ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName)) return;
    if (event.code === 'Space' || event.code === 'ArrowRight') { event.preventDefault(); engine?.primary(); }
  };
  $('#primary').addEventListener('click', () => engine?.primary());
  $('#reveal-all').addEventListener('click', () => engine?.revealAll());
  document.addEventListener('keydown', onKey);
  const ready = init();
  return {
    ready,
    dispose() { disposed = true; document.removeEventListener('keydown', onKey); engine?.dispose(); engine = null; },
    setActive(value) { if (!value) engine?.renderer.setAnimationLoop(null); else if (engine) { engine.last = performance.now(); engine.resize(); engine.renderer.setAnimationLoop(engine.frame); } },
  };
}
