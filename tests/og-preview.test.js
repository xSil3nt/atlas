import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeckPreviewMeta, buildEventPreviewMeta } from '../worker/deck-preview.js';
import { ORGAN_COLORS, computeDeckSummary, selectShowcaseCards } from '../shared/deck-theme.js';

const origin = 'https://atlas.shazin.dev';
const sha = 'a'.repeat(40);
const shareToken = 'b'.repeat(64);

test('computeDeckSummary and selectShowcaseCards derive organ weights, cost curve, and cover-first showcase', () => {
  const catalog = new Map([
    ['Heart/Lycanhead.png', { name: 'Lycanhead', group: 'Heart', type: 'Creation', rarity: 'Peculiar', cost: { Heart: 4 } }],
    ['Blood/Altar Familiar.png', { name: 'Altar Familiar', group: 'Blood', type: 'Creation', rarity: 'Common', cost: { Blood: 2 } }],
    ['Blood/Cadaver Study.png', { name: 'Cadaver Study', group: 'Blood', type: 'Scheme', rarity: 'Common', cost: { Blood: 2 } }],
    ['Multi/Sanguine Alliance.png', { name: 'Sanguine Alliance', group: 'Multi', type: 'Creation', rarity: 'Peculiar', cost: { Blood: 3, Heart: 3 } }],
    ['Heart/Big Titan.png', { name: 'Big Titan', group: 'Heart', type: 'Creation', rarity: 'Common', cost: { Heart: 7 } }],
    ['Resource/Common/Animal Carcass.png', { name: 'Animal Carcass', group: 'Resource', type: 'Common Corpse' }],
  ]);
  const deck = {
    cover: 'Heart/Lycanhead.png',
    contents: {
      main: {
        'Blood/Altar Familiar.png': 3,
        'Heart/Lycanhead.png': 2,
        'Blood/Cadaver Study.png': 2,
        'Multi/Sanguine Alliance.png': 1,
        'Heart/Big Titan.png': 1,
      },
      resource: {
        'Resource/Common/Animal Carcass.png': 20,
      },
    },
  };

  const summary = computeDeckSummary(deck, path => catalog.get(path));
  assert.equal(summary.mainTotal, 9);
  assert.equal(summary.resourceTotal, 20);
  assert.equal(summary.creations, 7);
  assert.equal(summary.schemes, 2);
  assert.equal(summary.organTotals.Heart, 2 * 4 + 3 + 7);
  assert.equal(summary.organTotals.Blood, 3 * 2 + 2 * 2 + 3);
  assert.equal(summary.primaryOrgan, 'Heart');
  assert.equal(summary.secondaryOrgan, 'Blood');
  assert.equal(summary.themeColor, ORGAN_COLORS.Heart);
  assert.equal(summary.costBuckets[2].count, 5);
  assert.equal(summary.costBuckets[4].count, 2);
  assert.equal(summary.costBuckets[6].count, 2);
  assert.ok(Math.abs(summary.avgCost - ((3 * 2 + 2 * 4 + 2 * 2 + 6 + 7) / 9)) < 1e-9);

  const showcase = selectShowcaseCards(deck, path => catalog.get(path), 5);
  assert.equal(showcase[0], 'Heart/Lycanhead.png');
  assert.equal(showcase[1], 'Blood/Altar Familiar.png');
  assert.equal(showcase.length, 5);
  assert.equal(new Set(showcase).size, 5);
});

test('buildDeckPreviewMeta upgrades to summary_large_image with stored preview and falls back gracefully without one', () => {
  const withStoredPreview = buildDeckPreviewMeta({
    name: 'Blood "Aggro" <Test>',
    description: 'Fast pressure list',
    author: 'Shazin',
    mode: 'normal',
    cover: 'Heart/Lycanhead.png',
    shareToken,
    revision: 3,
    previewRevision: 3,
    previewType: 'image/jpeg',
    previewThemeColor: '#dc2626',
    previewUpdatedAt: 1700000000,
    catalogSha: sha,
    contents: { main: { 'Blood/Altar Familiar.png': 3 }, resource: { 'Resource/Common/Animal Carcass.png': 20 } },
  }, origin, `/share/${shareToken}`);

  assert.equal(withStoredPreview.title, 'Blood "Aggro" <Test> · Lifestitchr Atlas');
  assert.equal(withStoredPreview.ogTitle, 'Blood "Aggro" <Test>');
  assert.equal(withStoredPreview.themeColor, '#dc2626');
  assert.equal(withStoredPreview.cardType, 'summary_large_image');
  assert.equal(withStoredPreview.description, 'By Shazin · Constructed · 3 main, 20 resource · Fast pressure list');
  assert.equal(withStoredPreview.imageUrl, `${origin}/og/share/${shareToken}.jpg?v=3-1700000000`);
  assert.match(withStoredPreview.tagsHtml, /<meta name="theme-color" content="#dc2626">/);
  assert.match(withStoredPreview.tagsHtml, /<meta property="og:title" content="Blood &quot;Aggro&quot; &lt;Test&gt;">/);
  assert.match(withStoredPreview.tagsHtml, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(withStoredPreview.tagsHtml, /<meta property="og:image:width" content="1200">/);
  assert.match(withStoredPreview.tagsHtml, /<meta property="og:image:height" content="630">/);
  assert.match(withStoredPreview.tagsHtml, /<meta property="og:image:type" content="image\/jpeg">/);

  const fallbackFirstCard = buildDeckPreviewMeta({
    name: 'Brain Control',
    description: '',
    mode: 'normal',
    cover: null,
    catalogSha: null,
    contents: { main: { 'Brain/Neuron Dealer.png': 3 }, resource: {} },
  }, origin, '/share/' + 'c'.repeat(64));
  assert.equal(fallbackFirstCard.themeColor, ORGAN_COLORS.Brain);
  assert.equal(fallbackFirstCard.cardType, 'summary');
  assert.ok(fallbackFirstCard.imageUrl.endsWith('/main/Brain/Neuron%20Dealer.png'));
  assert.equal(fallbackFirstCard.description, 'Constructed · 3 main, 0 resource');
  assert.match(fallbackFirstCard.tagsHtml, /<meta name="twitter:card" content="summary">/);

  const stateless = buildDeckPreviewMeta({
    name: 'Guest Heartbeat',
    description: 'Quick build',
    mode: 'normal',
    counts: { main: 40, resource: 20 },
    sharePreviewId: 'f'.repeat(24),
    previewType: 'image/jpeg',
    previewThemeColor: '#dc2626',
  }, origin, `/share?mode=normal&p=${'f'.repeat(24)}`);
  assert.equal(stateless.cardType, 'summary_large_image');
  assert.equal(stateless.themeColor, '#dc2626');
  assert.equal(stateless.imageUrl, `${origin}/og/card/${'f'.repeat(24)}.jpg`);
  assert.equal(stateless.description, 'Constructed · 40 main, 20 resource · Quick build');
  assert.match(stateless.tagsHtml, /<meta property="og:image:width" content="1200">/);
  assert.match(stateless.tagsHtml, /<meta property="og:image:height" content="630">/);

  const missing = buildDeckPreviewMeta(null, origin, '/share/' + 'd'.repeat(64));
  assert.equal(missing.imageUrl, null);
  assert.equal(missing.description, 'This deck link is unavailable.');
});

test('buildEventPreviewMeta supports index, open, live, completed, and missing tournaments', () => {
  const index = buildEventPreviewMeta({ isIndex: true }, origin, '/events');
  assert.equal(index.title, 'Tournaments · Lifestitchr Atlas');
  assert.equal(index.imageUrl, `${origin}/icons/icon-512.png`);
  assert.match(index.tagsHtml, /<meta property="og:image" content="https:\/\/atlas\.shazin\.dev\/icons\/icon-512\.png">/);

  const open = buildEventPreviewMeta({
    title: 'Friday Limited',
    mode: 'pack',
    packCount: 6,
    status: 'open',
    playerCount: 12,
    hostName: 'Host',
  }, origin, '/events/' + '1'.repeat(64));
  assert.equal(open.title, 'Friday Limited · Lifestitchr Atlas');
  assert.equal(open.description, 'Limited (6 packs) · Signups open · 12 players · Host: Host');
  assert.equal(open.imageUrl, `${origin}/icons/icon-512.png`);

  const completed = buildEventPreviewMeta({
    title: 'Winter Open',
    mode: 'normal',
    status: 'completed',
    playerCount: 8,
    championName: 'Champ',
    championCardPath: 'Eye/The Myriad.png',
    catalogSha: sha,
  }, origin, '/events/' + '2'.repeat(64));
  assert.equal(completed.description, 'Constructed · Completed · 8 players · Champion: Champ');
  assert.ok(completed.imageUrl.endsWith(`/${sha}/Eye/The%20Myriad.png`));

  const missing = buildEventPreviewMeta(null, origin, '/events/' + '3'.repeat(64));
  assert.equal(missing.imageUrl, null);
  assert.equal(missing.description, 'This tournament link is unavailable.');
});

test('the library can lazy-load the saved deck preview renderer', async () => {
  const preview = await import('../shared/deck-preview-card.js');
  assert.equal(typeof preview.renderDeckPreviewBlob, 'function');
  assert.equal(typeof preview.uploadStatelessSharePreview, 'function');
});
