import { isCatalogSha, pinnedCardUrl, repoUrl } from './cards-source.js';
import { deckAnalytics, identityColors } from './deck-analytics-model.js';
import { modeLabel } from './modes.js';
import {
  DEFAULT_THEME_COLOR,
  ORGAN_COLORS,
  computeDeckSummary,
  selectShowcaseCards,
} from './deck-theme.js';

export const PREVIEW_WIDTH = 1200;
export const PREVIEW_HEIGHT = 630;
export const MAX_PREVIEW_BYTES = 350_000;

const TARGET_UPLOAD_BYTES = 320_000;
const CARD_BASE_W = 294;
const CARD_BASE_H = 410;
const FAN_CENTER_X = 905;
const FAN_CENTER_Y = 315;

const FAN_PRESETS = {
  1: [
    { x: 0, y: -2, rot: 0, scale: 1.05, dim: 0, hero: true },
  ],
  2: [
    { x: 78, y: 14, rot: 0.15, scale: 0.89, dim: 0.22, hero: false },
    { x: -46, y: -4, rot: -0.04, scale: 1.0, dim: 0, hero: true },
  ],
  3: [
    { x: -116, y: 16, rot: -0.16, scale: 0.86, dim: 0.22, hero: false },
    { x: 116, y: 16, rot: 0.16, scale: 0.86, dim: 0.22, hero: false },
    { x: 0, y: -4, rot: 0, scale: 1.0, dim: 0, hero: true },
  ],
  4: [
    { x: 152, y: 32, rot: 0.26, scale: 0.76, dim: 0.34, hero: false },
    { x: -112, y: 16, rot: -0.16, scale: 0.86, dim: 0.20, hero: false },
    { x: 94, y: 12, rot: 0.14, scale: 0.88, dim: 0.18, hero: false },
    { x: -16, y: -4, rot: -0.02, scale: 1.0, dim: 0, hero: true },
  ],
  5: [
    { x: -146, y: 32, rot: -0.26, scale: 0.74, dim: 0.36, hero: false },
    { x: 146, y: 32, rot: 0.26, scale: 0.74, dim: 0.36, hero: false },
    { x: -94, y: 14, rot: -0.14, scale: 0.87, dim: 0.18, hero: false },
    { x: 94, y: 14, rot: 0.14, scale: 0.87, dim: 0.18, hero: false },
    { x: 0, y: -4, rot: 0, scale: 1.0, dim: 0, hero: true },
  ],
};

function hexToRgb(hex) {
  const clean = /^#?([a-f\d]{6})$/i.exec(hex || '')?.[1] || '6366f1';
  const num = Number.parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function topRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

function loadImage(src, timeoutMs = 4000) {
  if (!src) return Promise.resolve(null);
  return new Promise(resolve => {
    const img = new Image();
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.crossOrigin = 'anonymous';
    img.onload = () => finish(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function resolveCardUrl(path, deck, cardMeta, artworkByPath) {
  return cardMeta?.(path)?.url
    || artworkByPath?.get?.(path)
    || (isCatalogSha(deck?.catalogSha) ? pinnedCardUrl(deck.catalogSha, path) : repoUrl(path));
}

function truncateToWidth(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
    end -= 1;
  }
  return end > 0 ? `${text.slice(0, end).trimEnd()}…` : '…';
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { lines: [], truncated: false };
  const words = clean.split(' ');
  const lines = [];
  let current = '';
  let truncated = false;

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
      continue;
    }
    if (lines.length + 1 >= maxLines) {
      const remaining = [current, ...words.slice(i)].filter(Boolean).join(' ');
      lines.push(truncateToWidth(ctx, remaining, maxWidth));
      truncated = true;
      current = '';
      break;
    }
    if (current) {
      lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        lines[lines.length - 1] = truncateToWidth(ctx, `${current} ${word}`, maxWidth);
        current = '';
        truncated = true;
      }
    } else {
      lines.push(truncateToWidth(ctx, word, maxWidth));
      truncated = true;
    }
  }

  if (current) {
    if (lines.length >= maxLines) {
      truncated = true;
    } else {
      lines.push(current);
    }
  }

  return { lines: lines.slice(0, maxLines), truncated };
}

function fitTitleLayout(ctx, title, maxWidth) {
  const clean = String(title || 'Shared deck').trim() || 'Shared deck';
  for (const size of [64, 52, 42]) {
    ctx.font = `700 ${size}px "Outfit", system-ui, sans-serif`;
    const wrapped = wrapLines(ctx, clean, maxWidth, 2);
    if (!wrapped.truncated) {
      return { size, lineHeight: Math.round(size * 1.12), lines: wrapped.lines };
    }
  }
  ctx.font = '700 42px "Outfit", system-ui, sans-serif';
  return {
    size: 42,
    lineHeight: 47,
    lines: wrapLines(ctx, clean, maxWidth, 2).lines,
  };
}

function drawBackground(ctx, coverImg, primaryColor) {
  ctx.fillStyle = '#0c0f17';
  ctx.fillRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);

  if (coverImg) {
    const coverAreaX = 420;
    const coverAreaW = PREVIEW_WIDTH - coverAreaX;
    const scale = Math.max(coverAreaW / coverImg.naturalWidth, PREVIEW_HEIGHT / coverImg.naturalHeight);
    const drawW = coverImg.naturalWidth * scale;
    const drawH = coverImg.naturalHeight * scale;
    const drawX = coverAreaX + (coverAreaW - drawW) / 2;
    const drawY = (PREVIEW_HEIGHT - drawH) / 2;

    ctx.save();
    ctx.globalAlpha = 0.28;
    try {
      ctx.filter = 'blur(28px)';
    } catch {}
    ctx.drawImage(coverImg, drawX, drawY, drawW, drawH);
    ctx.filter = 'none';
    ctx.restore();
  }

  const mask = ctx.createLinearGradient(0, 0, PREVIEW_WIDTH, 0);
  mask.addColorStop(0, '#0c0f17');
  mask.addColorStop(0.46, '#0c0f17');
  mask.addColorStop(0.74, 'rgba(12, 15, 23, 0.72)');
  mask.addColorStop(1, 'rgba(12, 15, 23, 0.42)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);

  const glow = ctx.createRadialGradient(FAN_CENTER_X, FAN_CENTER_Y, 20, FAN_CENTER_X, FAN_CENTER_Y, 380);
  glow.addColorStop(0, rgba(primaryColor, 0.16));
  glow.addColorStop(1, 'rgba(12, 15, 23, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
}

function drawTopEyebrow(ctx, modeText, primaryColor) {
  const x = 56;
  const y = 66;
  const formatText = String(modeText || 'Constructed').toUpperCase();

  ctx.font = '700 18px "Inter", system-ui, sans-serif';
  ctx.fillStyle = primaryColor;
  ctx.fillText(formatText, x, y);
}

function drawOrganAndTypeRow(ctx, summary, tokenImages, startY, maxWidth) {
  let cursorX = 56;
  let cursorY = startY;
  const iconSize = 28;

  for (const [organ, weight] of summary.activeOrgans) {
    const label = String(weight);
    ctx.font = '700 22px "Inter", system-ui, sans-serif';
    const itemW = iconSize + 9 + ctx.measureText(label).width;
    if (cursorX > 56 && cursorX + itemW > 56 + maxWidth) break;

    const icon = tokenImages.get(organ);
    if (icon) {
      ctx.drawImage(icon, cursorX, cursorY - 21, iconSize, iconSize);
    } else {
      ctx.beginPath();
      ctx.arc(cursorX + iconSize / 2, cursorY - 7, 9, 0, Math.PI * 2);
      ctx.fillStyle = ORGAN_COLORS[organ] || DEFAULT_THEME_COLOR;
      ctx.fill();
    }

    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(label, cursorX + iconSize + 9, cursorY);
    cursorX += itemW + 22;
  }

  const typeParts = [];
  if (summary.creations > 0) typeParts.push(`${summary.creations} Creation${summary.creations === 1 ? '' : 's'}`);
  if (summary.schemes > 0) typeParts.push(`${summary.schemes} Scheme${summary.schemes === 1 ? '' : 's'}`);
  if (!typeParts.length) return cursorY;

  const splitText = typeParts.join(' · ');
  ctx.font = '500 19px "Inter", system-ui, sans-serif';
  const splitW = ctx.measureText(splitText).width;
  if (summary.activeOrgans.length === 0) {
    ctx.fillStyle = '#8b93a8';
    ctx.fillText(truncateToWidth(ctx, splitText, maxWidth), 56, cursorY);
  } else if (cursorX + splitW <= 56 + maxWidth) {
    ctx.fillStyle = '#475569';
    ctx.fillText('·', cursorX - 14, cursorY);
    ctx.fillStyle = '#8b93a8';
    ctx.fillText(splitText, cursorX + 4, cursorY);
  } else if (cursorY + 34 <= 406) {
    ctx.fillStyle = '#8b93a8';
    ctx.fillText(truncateToWidth(ctx, splitText, maxWidth), 56, cursorY + 34);
    cursorY += 34;
  }
  return cursorY;
}

function drawCardsBreakdown(ctx, summary, analytics, contentBottom) {
  const x = 56;
  const width = 500;
  const dividerY = Math.min(420, Math.max(240, contentBottom + 24));
  const headingY = dividerY + 30;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
  ctx.fillRect(x, dividerY, width, 1);

  ctx.font = '700 22px "Inter", system-ui, sans-serif';
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText('Cards Breakdown', x, headingY);

  if (summary.avgCost !== null) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(`Avg ${summary.avgCost.toFixed(1)}`, x + width, headingY);
    ctx.textAlign = 'left';
  }

  if (summary.mainTotal === 0) {
    ctx.font = '600 22px "Outfit", system-ui, sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.fillText(`Resource Deck · ${summary.resourceTotal} cards`, x + width / 2, 522);
    ctx.textAlign = 'left';
    return;
  }

  const { bins } = analytics.breakdown();
  const maxCount = Math.max(...bins.map(bucket => bucket.count), 0);
  if (maxCount === 0) {
    ctx.font = '600 22px "Outfit", system-ui, sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.fillText(`${summary.mainTotal} Main · ${summary.resourceTotal} Resource`, x + width / 2, 522);
    ctx.textAlign = 'left';
    return;
  }

  const colW = width / bins.length;
  const barW = Math.min(68, colW * .72);
  const baselineY = 560;
  const maxBarH = baselineY - headingY - 30;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(x, baselineY, width, 1);

  for (let i = 0; i < bins.length; i += 1) {
    const bucket = bins[i];
    const barX = Math.round(x + i * colW + (colW - barW) / 2);

    if (bucket.count > 0) {
      const barH = Math.max(8, Math.round((bucket.count / maxCount) * maxBarH));
      const barY = baselineY - barH;
      let bottom = baselineY;
      ctx.save();
      topRoundedRectPath(ctx, barX, barY, barW, barH, 4);
      ctx.clip();
      for (const segment of bucket.segments) {
        const height = barH * segment.count / bucket.count;
        const [left, right] = identityColors(segment.identity);
        let fill = left;
        if (right) {
          fill = ctx.createLinearGradient(barX, 0, barX + barW, 0);
          fill.addColorStop(.14, left);
          fill.addColorStop(.86, right);
        }
        ctx.fillStyle = fill;
        ctx.fillRect(barX, bottom - height, barW, height);
        bottom -= height;
      }
      ctx.restore();

      ctx.font = '700 17px "Inter", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'center';
      ctx.fillText(String(bucket.count), barX + barW / 2, barY - 7);
    }

    ctx.font = '600 16px "Inter", system-ui, sans-serif';
    ctx.fillStyle = '#8b93a8';
    ctx.textAlign = 'center';
    ctx.fillText(bucket.label, barX + barW / 2, 585);
  }
  ctx.textAlign = 'left';
}

function drawShowcaseFan(ctx, loadedCards, primaryColor) {
  if (!loadedCards.length) {
    const w = 264;
    const h = 368;
    const x = FAN_CENTER_X - w / 2;
    const y = FAN_CENTER_Y - h / 2;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 16;
    roundedRectPath(ctx, x, y, w, h, 14);
    ctx.fillStyle = '#141824';
    ctx.fill();
    ctx.restore();

    roundedRectPath(ctx, x, y, w, h, 14);
    ctx.strokeStyle = rgba(primaryColor, 0.55);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.font = '700 24px "Outfit", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ATLAS', FAN_CENTER_X, FAN_CENTER_Y);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    return;
  }

  const preset = FAN_PRESETS[Math.min(loadedCards.length, 5)];
  const backCards = loadedCards.slice(1);
  const drawOrder = preset.map(slot => (slot.hero ? { slot, img: loadedCards[0] } : { slot, img: backCards.shift() }))
    .filter(item => item.img);

  for (const { slot, img } of drawOrder) {
    const w = Math.round(CARD_BASE_W * slot.scale);
    const h = Math.round(CARD_BASE_H * slot.scale);
    const rx = Math.round(w * 0.05);

    ctx.save();
    ctx.translate(FAN_CENTER_X + slot.x, FAN_CENTER_Y + slot.y);
    ctx.rotate(slot.rot);

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = slot.hero ? 42 : 28;
    ctx.shadowOffsetY = slot.hero ? 16 : 12;
    roundedRectPath(ctx, -w / 2, -h / 2, w, h, rx);
    ctx.fillStyle = '#0c0f17';
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, -w / 2, -h / 2, w, h, rx);
    ctx.clip();
    ctx.drawImage(img, -w / 2, -h / 2, w, h);

    if (slot.dim > 0) {
      ctx.fillStyle = `rgba(12, 15, 23, ${slot.dim})`;
      ctx.fillRect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();

    roundedRectPath(ctx, -w / 2, -h / 2, w, h, rx);
    ctx.strokeStyle = slot.hero ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
}

export async function renderDeckPreviewCanvas(deck, {
  cardMeta = null,
  artworkByPath = null,
  author = null,
  tokenBase = '/tokens',
} = {}) {
  if (typeof document === 'undefined') {
    throw new Error('Deck preview canvas requires a browser document.');
  }
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 1500)),
    ]);
  }

  const summary = computeDeckSummary(deck, cardMeta);
  const primaryColor = summary.themeColor || DEFAULT_THEME_COLOR;
  const showcasePaths = selectShowcaseCards(deck, cardMeta, 5);

  const [loadedCardList, tokenEntries] = await Promise.all([
    Promise.all(showcasePaths.map(path => loadImage(resolveCardUrl(path, deck, cardMeta, artworkByPath)))),
    Promise.all(summary.activeOrgans.map(async ([organ]) => [
      organ,
      await loadImage(`${tokenBase.replace(/\/$/, '')}/${organ.toLowerCase()}.png`, 2500),
    ])),
  ]);

  const loadedCards = loadedCardList.filter(Boolean);
  const tokenImages = new Map(tokenEntries.filter(([, img]) => Boolean(img)));

  const canvas = document.createElement('canvas');
  canvas.width = PREVIEW_WIDTH;
  canvas.height = PREVIEW_HEIGHT;
  const ctx = canvas.getContext('2d');

  drawBackground(ctx, loadedCards[0] || null, primaryColor);
  drawTopEyebrow(ctx, modeLabel(deck?.mode) || 'Constructed', primaryColor);

  const leftMaxWidth = 515;
  const titleLayout = fitTitleLayout(ctx, deck?.name || 'Shared deck', leftMaxWidth);
  let cursorY = 136;
  ctx.font = `700 ${titleLayout.size}px "Outfit", system-ui, sans-serif`;
  ctx.fillStyle = '#f8fafc';
  for (const line of titleLayout.lines) {
    ctx.fillText(line, 56, cursorY);
    cursorY += titleLayout.lineHeight;
  }

  cursorY = titleLayout.lines.length === 1 ? 174 : cursorY - titleLayout.lineHeight + 36;
  const resolvedAuthor = (author ?? deck?.author ?? '').trim();
  const countBits = [`${summary.mainTotal} Main`, `${summary.resourceTotal} Resource`];
  if (deck?.mode === 'pack' && Number(deck?.packsOpened) > 0) {
    countBits.push(`${deck.packsOpened}/6 Packs`);
  }
  const countsText = countBits.join(', ');

  if (resolvedAuthor) {
    const authorText = `By ${resolvedAuthor}`;
    ctx.font = '600 23px "Inter", system-ui, sans-serif';
    const fullMeta = `${authorText} · ${countsText}`;
    if (ctx.measureText(fullMeta).width <= leftMaxWidth) {
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(authorText, 56, cursorY);
      const authorW = ctx.measureText(authorText).width;
      ctx.font = '500 22px "Inter", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(` · ${countsText}`, 56 + authorW, cursorY);
    } else {
      ctx.font = '500 21px "Inter", system-ui, sans-serif';
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(truncateToWidth(ctx, fullMeta, leftMaxWidth), 56, cursorY);
    }
  } else {
    ctx.font = '500 22px "Inter", system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(truncateToWidth(ctx, countsText, leftMaxWidth), 56, cursorY);
  }
  cursorY += 32;

  const cleanDesc = (deck?.description || '').replace(/\s+/g, ' ').trim();
  if (cleanDesc) {
    ctx.font = '400 20px "Inter", system-ui, sans-serif';
    const descLines = wrapLines(ctx, cleanDesc, leftMaxWidth, 2).lines;
    if (descLines.length) {
      cursorY += 4;
      for (const line of descLines) {
        if (cursorY > 365) break;
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(line, 56, cursorY);
        cursorY += 27;
      }
      cursorY += 14;
    }
  } else {
    cursorY += 10;
  }

  if (cursorY <= 398) {
    cursorY = drawOrganAndTypeRow(ctx, summary, tokenImages, cursorY, leftMaxWidth);
  }

  drawCardsBreakdown(ctx, summary, deckAnalytics(deck?.contents?.main ?? deck?.main, cardMeta), cursorY);
  drawShowcaseFan(ctx, loadedCards, primaryColor);

  return { canvas, themeColor: primaryColor, summary };
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode deck preview image.'));
    }, type, quality);
  });
}

export async function renderDeckPreviewBlob(deck, options = {}) {
  const { canvas, themeColor, summary } = await renderDeckPreviewCanvas(deck, options);
  let blob = null;
  for (const quality of [0.88, 0.78, 0.68]) {
    blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    if (blob.size <= TARGET_UPLOAD_BYTES) break;
  }
  return {
    blob,
    contentType: 'image/jpeg',
    themeColor,
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    summary,
  };
}

export async function uploadStatelessSharePreview(deck, options = {}) {
  try {
    const { blob, contentType, themeColor } = await renderDeckPreviewBlob(deck, options);
    const response = await fetch('/api/share-preview', {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'X-Atlas-Theme-Color': themeColor,
      },
      body: blob,
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    if (!data?.id) return null;
    return { id: data.id, themeColor: data.themeColor || themeColor };
  } catch {
    return null;
  }
}
