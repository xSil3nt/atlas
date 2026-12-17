import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeckPreviewMeta, buildEventPreviewMeta } from '../worker/deck-preview.js';

const origin = 'https://atlas.shazin.dev';
const sha = 'a'.repeat(40);

test('buildDeckPreviewMeta emits og:image, twitter:card, canonical url, and safe escaped metadata', () => {
  const withCover = buildDeckPreviewMeta({
    name: 'Blood "Aggro" <Test>',
    description: 'Fast pressure list',
    author: 'Shazin',
    mode: 'normal',
    cover: 'Heart/Lycanhead.png',
    catalogSha: sha,
    contents: { main: { 'Blood/Altar Familiar.png': 3 }, resource: { 'Resource/Common/Animal Carcass.png': 20 } },
  }, origin, '/share/' + 'b'.repeat(64));

  assert.equal(withCover.title, 'Blood "Aggro" <Test> · Lifestitchr Atlas');
  assert.match(withCover.description, /By Shazin · Fast pressure list/);
  assert.ok(withCover.imageUrl.endsWith(`/${sha}/Heart/Lycanhead.png`));
  assert.match(withCover.tagsHtml, /<meta property="og:image" content="https:\/\/[^"]+\/Heart\/Lycanhead\.png">/);
  assert.match(withCover.tagsHtml, /<meta name="twitter:card" content="summary">/);
  assert.match(withCover.tagsHtml, /<meta name="twitter:image" content="https:\/\/[^"]+\/Heart\/Lycanhead\.png">/);
  assert.match(withCover.tagsHtml, /&quot;Aggro&quot; &lt;Test&gt;/);

  const fallbackFirstCard = buildDeckPreviewMeta({
    name: 'Brain Control',
    description: '',
    mode: 'normal',
    cover: null,
    catalogSha: null,
    contents: { main: { 'Brain/Neuron Dealer.png': 3 }, resource: {} },
  }, origin, '/share/' + 'c'.repeat(64));
  assert.ok(fallbackFirstCard.imageUrl.endsWith('/main/Brain/Neuron%20Dealer.png'));
  assert.equal(fallbackFirstCard.description, 'Constructed · 3 main, 0 resource');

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
