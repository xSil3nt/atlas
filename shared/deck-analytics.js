import './deck-analytics.css';
import { el, tokenIcon } from './dom.js';
import { bindCardPreview, renderDeckSections } from './deck-view.js';
import { ANALYTICS_COLORS, deckAnalytics, identityBackground } from './deck-analytics-model.js';

const heading = text => el('h3', { text });
const section = (...children) => el('section', { className: 'analytics-panel' }, children);
const pct = value => value > .9995 && value < 1 - 1e-10 ? '>99.9%' : value > 1e-10 && value < .0005 ? '<0.1%' : (value * 100).toFixed(1).replace(/\.0$/, '') + '%';
const width = (value, color) => el('i', { style: `width:${value * 100}%;background:${color}` });
const track = (...children) => el('div', { className: 'analytics-track' }, children);
const dot = identity => el('i', { className: 'analytics-dot', style: `background:${identityBackground(identity)}` });

function cardDetails(cards, options) {
  return el('div', { className: 'analytics-details' }, cards.map(card => {
    const row = el('div', { className: 'analytics-detail-row' }, [
      dot(card.identity), el('span', { text: card.name }),
      ...Object.entries(card.cost || {}).flatMap(([organ, count]) => Array.from({ length: count }, () => tokenIcon(organ))),
      el('b', { text: `×${card.count}` }),
    ]);
    bindCardPreview(row, card.url ? card : null, options);
    return row;
  }));
}

export function renderDeckAnalytics(container, options) {
  const model = deckAnalytics(options.main, options.cardMeta);
  const stats = el('div', { className: 'analytics-stats' }, [
    ['Average cost', model.average?.toFixed(2) ?? '—'], ['Creations', model.creations],
    ['Schemes', model.schemes], ['Cost 2 or less', model.low],
  ].map(([label, value]) => el('div', {}, [el('span', { text: label }), el('strong', { text: value })])));
  const filters = el('div', { className: 'analytics-filters', role: 'group', 'aria-label': 'Card type' });
  const legend = el('div', { className: 'analytics-legend' });
  const bars = el('div', { className: 'analytics-bars' });
  const details = el('div', { className: 'analytics-bin-details', hidden: true });
  let pinned = false;
  const demand = section();
  const chart = section(el('div', { className: 'analytics-head' }, [heading('Cards Breakdown'), filters]), legend, bars, details);
  chart.classList.add('analytics-chart');
  chart.addEventListener('mouseleave', () => { if (!pinned) details.hidden = true; });
  chart.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !details.hidden) {
      event.preventDefault();
      event.stopPropagation();
      details.hidden = true;
      pinned = false;
    }
  });
  const modes = [['all', 'All'], ['creation', 'Creations'], ['scheme', 'Schemes']];
  let selected = 'all';
  for (const [mode, label] of modes) filters.append(el('button', { type: 'button', text: label, onClick() { selected = mode; renderChart(); } }));
  function renderChart() {
    filters.querySelectorAll('button').forEach((button, i) => button.setAttribute('aria-pressed', String(modes[i][0] === selected)));
    const { bins, identities, demand: organs, missing } = model.breakdown(selected);
    legend.replaceChildren(...identities.map(identity => el('span', {}, [dot(identity), identity])));
    if (missing) legend.append(el('span', { text: `${missing} cards without cost data` }));
    pinned = false;
    details.hidden = true;
    details.replaceChildren();
    const max = Math.max(1, ...bins.map(bin => bin.count));
    bars.replaceChildren(...bins.map(bin => {
      const show = () => {
        details.replaceChildren(el('div', { className: 'analytics-head' }, [
          el('strong', { text: `Cost ${bin.label} · ${bin.count} cards` }),
          el('button', { type: 'button', className: 'analytics-close', text: '×', 'aria-label': 'Close card details',
            onClick() { pinned = false; details.hidden = true; } }),
        ]), cardDetails(bin.cards, options));
        details.hidden = false;
      };
      return el('button', { type: 'button', className: 'analytics-bar', disabled: !bin.count,
        'aria-label': `Cost ${bin.label}, ${bin.count} cards`, onMouseenter: show, onFocus: show, onClick() { pinned = true; show(); } }, [
        el('b', { text: bin.count || '' }),
        ...[...bin.segments].reverse().map(segment => el('i', { style: `height:${segment.count / max * 150}px;background:${identityBackground(segment.identity)}` })),
        el('small', { text: bin.label }),
      ]);
    }));
    const total = organs.reduce((sum, [, count]) => sum + count, 0);
    demand.replaceChildren(el('div', { className: 'analytics-head' }, [heading('Organ demand'), el('small', { text: `${modes.find(([key]) => key === selected)[1]} · ${total} organs` })]),
      ...organs.map(([organ, count]) => el('div', { className: 'analytics-organ' }, [
        tokenIcon(organ), el('span', { text: organ }), track(width(count / organs[0][1], ANALYTICS_COLORS[organ])),
        el('b', { text: count }), el('small', { text: pct(count / total) }),
      ])));
  }
  renderChart();
  const share = count => model.total ? count / model.total : 0;
  const composition = section(heading('Composition'),
    track(width(share(model.creations), '#818cf8'), width(share(model.schemes), '#8493ad')),
    ...[['Creations', model.creations], ['Schemes', model.schemes]].map(([label, count]) =>
      el('div', { className: 'analytics-meter-label' }, [label, el('b', { text: `${count} · ${pct(share(count))}` })])));
  const hand = section(heading('Opening hand'), el('div', { className: 'analytics-odds' }, ['1+ Creation', '1+ Scheme', '1+ card costing 2 or less', '2+ cards costing 4 or more'].map((label, i) =>
    el('div', { className: 'analytics-meter' }, [
      el('div', { className: 'analytics-meter-label' }, [label, el('b', { text: pct(model.odds[i]) })]),
      track(width(model.odds[i], '#818cf8')),
    ]))));
  composition.classList.add('analytics-composition');
  hand.classList.add('analytics-hand');
  container.replaceChildren(stats, el('div', { className: 'analytics-grid' }, [chart, demand, composition, hand]));
}

export function openDeckAnalytics(options) {
  const dialog = el('dialog', { className: 'analytics-dialog', 'aria-label': 'Deck analytics' });
  const summary = el('div', { className: 'deck-analytics' });
  const lists = el('div', { className: 'deck-view__sections analytics-lists' });
  renderDeckAnalytics(summary, options);
  renderDeckSections(lists, { ...options, analytics: true });
  summary.querySelector('.analytics-grid').append(lists.firstElementChild);
  dialog.append(el('div', { className: 'analytics-dialog-head' }, [
    el('h2', { text: 'Deck analytics' }),
    el('button', { type: 'button', className: 'analytics-close', text: 'Close', onClick: () => dialog.close() }),
  ]), summary, lists);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
