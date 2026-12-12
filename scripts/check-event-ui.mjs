import { chromium, expect } from '@playwright/test';
import * as THREE from 'three';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FALLBACK_SHA } from '../shared/cards-source.js';

const origin = process.env.ATLAS_TEST_URL || 'http://127.0.0.1:5174';
const viewport = { width: Number(process.env.ATLAS_TEST_WIDTH || 1440), height: 900 };
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fallback = resolve(root, '.atlas-catalog', FALLBACK_SHA);
const fixture = JSON.parse(await readFile(join(fallback, 'catalog-fallback.json'), 'utf8'));
const allCards = [...Object.values(fixture.decks).flat(), ...fixture.resources];
if (allCards.length < 12) throw new Error('The local catalogue fixture needs at least twelve cards.');
const eventId = '8'.repeat(64);
const playerId = 'event-ui-player';
const deadline = Math.floor(Date.now() / 1000) + 1800;
const eventSettings = { access: 'public', capacity: 32, pack_count: 2, round_count: 3, round_minutes: 50,
  result_policy: 'confirm', deck_reveal_policy: 'after_event', pairing: { type: 'swiss' } };
const attendee = { userId: playerId, name: 'Event UI Player', status: 'checked_in' };
const serverPack = allCards.slice(0, 12).map((card, index) => ({ ...card,
  name: index === 0 ? 'Server-issued Event Card' : card.name, slotRole: card.rarity }));
const inventory = Object.fromEntries(serverPack.map(card => [card.path, 1]));
const requests = [];
let status = 'building';
let openedCount = 0;
let submission = null;
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--use-gl=angle'] });

async function dragEventSeal(page) {
  const root = page.locator('.event-pack-viewport');
  const scene = root.locator('#scene');
  const bounds = await scene.boundingBox();
  if (!bounds) throw new Error('Event pack scene is not visible.');
  const camera = new THREE.PerspectiveCamera(36, bounds.width / bounds.height, .1, 60);
  camera.position.set(0, .05, 7.5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const seal = new THREE.Vector3(0, 1.75, .088).applyEuler(new THREE.Euler(-.07, -.2, -.095)).project(camera);
  const x = bounds.x + (seal.x + 1) * bounds.width / 2;
  const y = bounds.y + (1 - seal.y) * bounds.height / 2;
  const dx = -Math.ceil(Math.min(bounds.width * .65, bounds.height * .48) * .93);
  if (![x, y, dx].every(Number.isFinite) || x < 0 || y < 0) throw new Error(`Invalid event seal position: ${JSON.stringify({ bounds, x, y, dx })}`);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 12 }); await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('.event-pack-viewport')?.dataset.phase === 'browsing', null, { timeout: 15000 });
}

try {
  const context = await browser.newContext({ acceptDownloads: true, viewport });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    requests.push({ path, method: request.method() });
    let payload = {};
    if (path === '/api/me') payload = { user: { id: playerId, name: 'Event UI Player', role: 'user' }, csrf: 'fixture-csrf' };
    else if (path === '/api/cards' || path === `/api/cards/${fixture.sha}`) payload = { ...fixture, stale: false };
    else if (path === '/api/events') payload = { events: [{ id: eventId, title: 'Fixture Limited Event', status,
      mode: 'pack', revision: status === 'building' ? 2 : 3, settings: eventSettings,
      entrantCount: 1, checkedInCount: 1 }] };
    else if (path === `/api/events/${eventId}/status`) payload = { event: { id: eventId, status,
      revision: status === 'building' ? 2 : 3, deadlines: { building: deadline } }, serverTime: Math.floor(Date.now() / 1000) };
    else if (path === `/api/events/${eventId}`) payload = {
      event: { id: eventId, title: 'Fixture Limited Event', mode: 'pack', status,
        revision: status === 'building' ? 2 : 3, settings: eventSettings, catalogSha: fixture.sha,
        deadlines: { registration: deadline - 3600, checkin: deadline - 1800, building: deadline } },
      entrants: [attendee], entrant: { ...attendee, packsOpened: openedCount,
        inventory: openedCount ? inventory : {}, lastPack: openedCount ? serverPack : null },
      submission,
    };
    else if (path === `/api/events/${eventId}/packs` && request.method() === 'POST') payload = {
      packsOpened: openedCount, packCount: eventSettings.pack_count, inventory: openedCount ? inventory : {},
      lastPack: openedCount ? serverPack : null,
    };
    else if (path === `/api/events/${eventId}/packs/${openedCount}/open` && request.method() === 'POST') {
      const index = openedCount;
      openedCount++;
      payload = { pack: serverPack, index, openedCount, inventory };
    }
    else if (path === '/api/decks') payload = { decks: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });
  await page.route('**/catalog-art/**', route => {
    const path = new URL(route.request().url()).pathname;
    const name = decodeURIComponent(path.slice(path.indexOf('/catalog-art/') + '/catalog-art/'.length));
    return route.fulfill({ path: join(fallback, 'catalog-art', name) });
  });
  await page.route('https://raw.githubusercontent.com/xSil3nt/lifestitchr-cards/**', route => {
    const path = new URL(route.request().url()).pathname;
    const mainIndex = path.lastIndexOf('/main/');
    const name = decodeURIComponent(mainIndex >= 0 ? path.slice(mainIndex + 6) : path.split('/').slice(2).join('/'));
    return route.fulfill({ path: join(fallback, 'catalog-art', name) });
  });

  await page.goto(`${origin}/events`);
  await page.getByRole('button', { name: /Fixture Limited Event/ }).click();
  await expect(page.getByRole('heading', { name: 'Fixture Limited Event' })).toBeVisible();
  await page.getByRole('button', { name: 'Open event packs' }).click();
  const builder = page.locator('.atlas-event-builder');
  await expect(builder.getByText('Last submitted revision:')).toBeVisible();
  await builder.getByRole('button', { name: 'Open next event pack' }).click();
  await expect(page.locator('.event-pack-dialog')).toBeVisible();
  expect(requests).toContainEqual({ path: `/api/events/${eventId}/packs`, method: 'POST' });
  expect(requests).toContainEqual({ path: `/api/events/${eventId}/packs/0/open`, method: 'POST' });

  const adapter = page.locator('.event-pack-dialog');
  const canvas = adapter.locator('.event-pack-viewport #scene canvas');
  await expect(canvas).toBeVisible({ timeout: 15000 });
  expect((await canvas.boundingBox()).height).toBeGreaterThan(100);
  if (process.env.ATLAS_EVENT_UI_SCREENSHOT) {
    await page.screenshot({ path: process.env.ATLAS_EVENT_UI_SCREENSHOT });
  }
  await dragEventSeal(page);
  await adapter.getByRole('button', { name: 'Skip' }).click();
  await expect(adapter.locator('#result-grid .result-card')).toHaveCount(12);
  await expect(adapter.locator('#result-grid')).toContainText('Server-issued Event Card');
  await adapter.getByRole('button', { name: 'Back to event deck' }).click();
  await expect(builder).toBeVisible();
  await builder.getByText('View latest pack').click();
  await expect(builder.locator('.event-builder-pool')).toContainText('Server-issued Event Card');

  status = 'locked';
  submission = { revision: 1, submittedAt: Math.floor(Date.now() / 1000) - 60, digest: 'fixture-digest',
    verifyUrl: `https://atlas.shazin.dev/verify/${'9'.repeat(64)}`,
    deck: { main: { [serverPack[0].path]: 25 }, resource: { [fixture.resources[0].path]: 10 } } };
  await builder.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: /Fixture Limited Event/ }).click();
  await page.getByRole('button', { name: 'Open event packs' }).click();
  const lockedBuilder = page.locator('.atlas-event-builder');
  await expect(lockedBuilder.getByRole('button', { name: 'Download registered main sheet' })).toBeVisible();
  await expect(lockedBuilder.getByRole('button', { name: 'Download registered resource sheet' })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await lockedBuilder.getByRole('button', { name: 'Download registered main sheet' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain('registered-main-sheet');
  await expect(lockedBuilder.getByRole('link', { name: 'View receipt' })).toHaveAttribute('href', submission.verifyUrl);
  expect(pageErrors).toEqual([]);
  expect(requests.filter(item => item.path.includes('/packs/') && item.method === 'POST').map(item => item.path))
    .toEqual([`/api/events/${eventId}/packs/0/open`]);
  console.log('PASS event UI opens the server pack in 3D, lists its cards, and downloads the locked registered sheet.');
  await context.close();
} finally {
  await browser.close();
}
