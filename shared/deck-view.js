import { totalCards } from './inventory.js';
import { totalCardCost } from './card-search.js';
import { RESOURCES } from './catalog.js';
import { copyText, el, fallbackCardName, flashCopied, tokenIcon } from './dom.js';

export function bindCardPreview(node, card, { attachPreview, openCardPreview } = {}) {
  if (!card) return;
  attachPreview?.(node, card);
  if (!openCardPreview) return;
  node.tabIndex = 0;
  node.addEventListener('click', () => openCardPreview(card));
  node.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openCardPreview(card);
    }
  });
}

export function renderDeckBreakdown(container, mainEntries, cardMeta, { packsOpened, mode } = {}) {
  container.replaceChildren();
  const entries = Array.isArray(mainEntries) ? mainEntries : Object.entries(mainEntries || {});
  const totals = Object.fromEntries(RESOURCES.map(resource => [resource, 0]));
  let creations = 0;
  let schemes = 0;

  for (const [path, count] of entries) {
    const card = cardMeta(path);
    const amount = Number(count);
    if (!card || !amount) continue;
    if (card.type === 'Creation' || card.type === 'Creation?') creations += amount;
    if (card.type === 'Scheme') schemes += amount;
    for (const resource of RESOURCES) {
      if (card.cost?.[resource]) totals[resource] += Number(card.cost[resource]) * amount;
    }
  }

  for (const resource of RESOURCES) {
    if (!totals[resource]) continue;
    container.append(el('span', { className: 'breakdown-chip' }, [
      el('img', { className: 'rtoken', src: `/tokens/${resource.toLowerCase()}.png`, alt: resource }),
      document.createTextNode(String(totals[resource])),
    ]));
  }
  if (creations) {
    container.append(el('span', { className: 'deck-view__breakdown-stat', text: `${creations} creation${creations === 1 ? '' : 's'}` }));
  }
  if (schemes) {
    container.append(el('span', { className: 'deck-view__breakdown-stat', text: `${schemes} scheme${schemes === 1 ? '' : 's'}` }));
  }
  if (mode === 'pack' && packsOpened !== undefined) {
    container.append(el('span', { className: 'deck-view__breakdown-stat', text: `${packsOpened || 0}/6 packs` }));
  }
  container.hidden = !container.childElementCount;
}

export function renderDeckSections(container, {
  main,
  resource,
  cardMeta,
  artworkByPath,
  exportDeckSheet,
  getExportDeck,
  notify,
  attachPreview,
  openCardPreview,
  sectionHeadingTag = 'h3',
  analytics = false,
}) {
  container.replaceChildren();
  const labelFor = path => cardMeta(path)?.name || fallbackCardName(path);

  const sections = [['main', 'Main deck', main], ['resource', 'Resource deck', resource]];
  if (analytics) sections.reverse();
  for (const [sectionKey, label, contents] of sections) {
    const entries = Object.entries(contents || {})
      .filter(([, count]) => Number(count) > 0)
      .sort(([a], [b]) => labelFor(a).localeCompare(labelFor(b)));
    const sectionTotal = entries.reduce((sum, [, count]) => sum + Number(count), 0);
    const section = el('section', { className: 'deck-view__section' });
    if (analytics) section.classList.add(sectionKey === 'main' ? 'analytics-main-list' : 'analytics-resource-list');

    const heading = el(sectionHeadingTag, {}, [
      el('span', { text: label }),
      el('span', { className: 'deck-view__section-count', text: String(sectionTotal) }),
    ]);
    const header = el('div', { className: 'deck-view__section-header' }, [heading]);

    const sheetInput = el('input', { readOnly: true, 'aria-label': `${label} TTSim link` });
    const copySheetBtn = el('button', { type: 'button', className: 'atlas-ghost', text: 'Copy' });
    const sheetRow = el('div', { className: 'deck-view__ttsim-link', hidden: true }, [sheetInput, copySheetBtn]);
    copySheetBtn.addEventListener('click', async () => {
      if (await copyText(sheetInput.value)) {
        flashCopied(copySheetBtn, 'Copy', { label: 'Copied', duration: 1500 });
      } else {
        sheetInput.select();
        notify?.('Could not copy link.', 'warning');
      }
    });

    if (exportDeckSheet) {
      const ttsimBtn = el('button', {
        type: 'button',
        className: 'atlas-ghost deck-view__ttsim-btn',
        text: 'TTSim Export',
        disabled: !sectionTotal,
      });
      ttsimBtn.addEventListener('click', async () => {
        const target = getExportDeck ? getExportDeck() : { contents: { main, resource } };
        if (!target) return;
        ttsimBtn.disabled = true;
        ttsimBtn.textContent = 'Uploading…';
        try {
          const result = await exportDeckSheet(sectionKey, target);
          if (result?.url) {
            sheetInput.value = result.url;
            sheetRow.hidden = false;
            ttsimBtn.textContent = result.copied ? 'Link copied!' : 'Link ready';
          } else if (result?.downloaded) {
            ttsimBtn.textContent = 'Downloaded';
          } else {
            ttsimBtn.textContent = 'Upload failed';
          }
        } catch (error) {
          ttsimBtn.textContent = 'Upload failed';
          notify?.(error.message || 'Could not export TTSim sheet.', 'warning');
        } finally {
          setTimeout(() => {
            if (!ttsimBtn.isConnected) return;
            const current = getExportDeck ? getExportDeck() : { contents: { main, resource } };
            ttsimBtn.textContent = 'TTSim Export';
            ttsimBtn.disabled = !totalCards(current?.contents?.[sectionKey]);
          }, 2000);
        }
      });
      header.append(ttsimBtn);
    }

    section.append(header, sheetRow);

    if (!entries.length) {
      section.append(el('p', { className: 'deck-view__empty', text: 'No cards' }));
      container.append(section);
      continue;
    }

    let list = el('ul');
    if (!analytics || sectionKey !== 'main') section.append(list);
    const group = path => cardMeta(path)?.type?.startsWith('Creation') ? 'Creations' : cardMeta(path)?.type === 'Scheme' ? 'Schemes' : 'Other';
    const groups = ['Creations', 'Schemes', 'Other'];
    const grouped = analytics && sectionKey === 'main';
    if (grouped) entries.sort(([a], [b]) => groups.indexOf(group(a)) - groups.indexOf(group(b)) || totalCardCost(cardMeta(a)) - totalCardCost(cardMeta(b)));
    let previousGroup;
    for (const [path, count] of entries) {
      if (grouped && group(path) !== previousGroup) {
        previousGroup = group(path);
        const copies = entries.filter(([key]) => group(key) === previousGroup).reduce((sum, [, n]) => sum + Number(n), 0);
        section.append(el('h5', { className: 'analytics-group-title', text: `${previousGroup} · ${copies}` }));
        list = el('ul');
        section.append(list);
      }
      const card = cardMeta(path);
      const name = card?.name || fallbackCardName(path);
      const row = el('li', { className: 'deck-view__card-row' });
      const thumbSrc = card?.url || artworkByPath?.get(path);
      if (thumbSrc) {
        row.append(el('img', { className: 'deck-view__card-thumb', src: thumbSrc, alt: '', loading: 'lazy' }));
      }
      const info = el('div', { className: 'deck-view__card-info' }, [
        el('span', { className: 'deck-view__card-name', text: name }),
      ]);
      if (analytics && card) {
        info.append(el('span', { className: 'deck-view__card-meta', text: sectionKey === 'resource' ?
          `${count} ${Number(count) === 1 ? 'copy' : 'copies'}` :
          card.type?.startsWith('Creation') && card.might != null && card.vigor != null ? `${card.might}/${card.vigor}` : card.type }));
      } else if (card?.group || card?.type) {
        const meta = el('span', { className: 'deck-view__card-meta' });
        if (RESOURCES.includes(card.group)) {
          meta.append(el('img', { src: `/tokens/${card.group.toLowerCase()}.png`, alt: '' }));
        }
        meta.append(document.createTextNode(
          [card.type, ...RESOURCES.filter(resource => card.cost?.[resource]).map(resource => `${card.cost[resource]} ${resource}`)]
            .filter(Boolean)
            .join(' · '),
        ));
        info.append(meta);
      }
      row.append(info);
      if (analytics && card) {
        const organs = sectionKey === 'resource' ? [...new Set(card.resources || [])] :
          RESOURCES.flatMap(organ => Array.from({ length: Number(card.cost?.[organ]) || 0 }, () => organ));
        row.append(el('span', { className: 'analytics-card-icons' }, organs.map(organ => tokenIcon(organ))));
      }
      if (analytics && sectionKey === 'resource') row.append(el('strong', { text: `${(Number(count) / sectionTotal * 100).toFixed(1).replace(/\.0$/, '')}%` }));
      else row.append(el('strong', { className: 'deck-view__card-count', text: `×${count}` }));
      bindCardPreview(row, card || (thumbSrc ? { name, url: thumbSrc } : null), { attachPreview, openCardPreview });
      list.append(row);
    }
    container.append(section);
  }
}
