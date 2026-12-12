import { chromium, expect } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { FALLBACK_SHA } from '../shared/cards-source.js';

const origin = process.env.ATLAS_TEST_URL || 'http://127.0.0.1:8787';
const fallback = '.atlas-catalog/' + FALLBACK_SHA;
const fixture = JSON.parse(await readFile(fallback + '/catalog-fallback.json', 'utf8'));
const cards = [...Object.values(fixture.decks).flat(), ...fixture.resources];
const selectedCards = cards.slice(0, 12);
const eventId = '2'.repeat(64);
const deadline = Math.floor(Date.now() / 1000) + 900;
const event = { id: eventId, title: 'December Sealed', status: 'registration', mode: 'pack', revision: 1,
  catalogSha: fixture.sha, adminName: 'Atlas host', entrantCount: 8, registrationDeadline: deadline,
  checkinDeadline: deadline + 600, settings: { capacity: 32, packCount: 6, roundCount: 4 } };
const browser = await chromium.launch({ headless: true });
await mkdir('test-results/atlas-v2-review', { recursive: true });
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname; if (path.endsWith('.js')) return route.continue();
      const json = path === '/api/cards' ? { ...fixture, stale: false } :
        path === '/api/me' ? { user: { id: 'fixture', name: 'Atlas host', role: 'admin' }, csrf: 'fixture' } :
        path === '/api/admin/cards' ? { headSha: fixture.sha, metadata: { cards: selectedCards }, paths: selectedCards.map(card => card.path) } :
        path === '/api/events' ? { events: [event, { ...event, id: '3'.repeat(64), title: 'Friday Constructed', mode: 'normal', status: 'completed', entrantCount: 14 }] } :
        path === '/api/events/' + eventId ? { event: { ...event, entrants: [], canManage: true } } :
        path === '/api/events/' + eventId + '/status' ? { revision: 1, status: 'registration' } :
        path === '/api/decks' ? { decks: [] } : {};
      return route.fulfill({ json });
    });
    await page.route('https://raw.githubusercontent.com/xSil3nt/lifestitchr-cards/**', route => {
      const name = new URL(route.request().url()).pathname.split('/').slice(4).join('/');
      return route.fulfill({ path: fallback + '/catalog-art/' + decodeURIComponent(name) });
    });
    await page.route('**/catalog-art/**', route => {
      const name = new URL(route.request().url()).pathname.split('/').slice(2).join('/');
      return route.fulfill({ path: fallback + '/catalog-art/' + decodeURIComponent(name) });
    });
    const screenshot = async name => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/atlas-v2-review/${name}-${width}.png` });
    };
    await page.goto(origin);
    await expect(page.locator('#results-count')).toContainText('cards');
    await page.locator('#grid .card-slot').first().click();
    await page.getByLabel('Atlas menu', { exact: true }).click();
    await screenshot('menu');
    await page.getByRole('button', { name: 'My Decks', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'My Decks' })).toBeVisible();
    await page.getByRole('textbox', { name: /Name for current deck/ }).fill('Heart starter');
    await page.getByRole('button', { name: /Save current deck/ }).click();
    await expect(page.getByRole('button', { name: /Heart starter/ })).toBeVisible();
    await screenshot('decks');
    await page.goto(origin + '/events');
    await expect(page.getByRole('heading', { name: 'Events', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /December Sealed/ }).click();
    await expect(page.getByRole('heading', { name: 'December Sealed' })).toBeVisible();
    await screenshot('events');
    await page.goto(origin + '/admin/cards');
    await expect(page.getByRole('heading', { name: 'Card editor', exact: true })).toBeVisible();
    await page.locator('.card-editor-select').first().click();
    await expect(page.getByRole('heading', { name: 'Card metadata' })).toBeVisible();
    await screenshot('cards');
    expect(errors).toEqual([]);
    await page.close();
    console.log(`PASS Atlas menu, deck library, events and card editor at ${width}px.`);
  }
} finally { await browser.close(); }
