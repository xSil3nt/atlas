import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dragSeal } from './pack-test-helpers.mjs';

const origin = process.env.ATLAS_TEST_URL || 'http://127.0.0.1:5174';
await mkdir('test-results/integration', { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--use-gl=angle'] });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('lifestitchr-packs-v2', '{"legacy":"untouched"}');
    localStorage.setItem('stitch-collection', '{"placeholder/0":7}');
    localStorage.setItem('stitch-sound', 'true');
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const phase = name => page.waitForFunction(value => document.body.dataset.phase === value, name);
  const openPacks = async () => {
    await page.locator('#mode-toggle').click();
    await page.locator('#mode-menu [data-mode=pack]').click();
  };
  const shot = async name => {
    await page.waitForFunction(() => [...document.images].filter(image => {
      const rect = image.getBoundingClientRect();
      return rect.width && rect.height && rect.top < innerHeight && rect.bottom > 0;
    }).every(image => image.complete));
    await page.screenshot({ path: `test-results/integration/${name}.png` });
  };

  await page.goto(origin);
  const api = await (await page.request.get(origin + '/api/cards')).json();
  const mainCount = Object.values(api.decks).flat().length;
  await expect(page.locator('#results-count')).toHaveText(`${mainCount} cards`);
  await page.locator('#grid .card-slot').first().click();
  await expect(page.locator('#card-total')).toContainText('1 / 40');
  await shot('atlas-before');

  await openPacks();
  await phase('sealed');
  await shot('sealed');
  await dragSeal(page);
  await expect(page.locator('#scene canvas')).toHaveCount(1);
  await expect(page.locator('#announcement')).toContainText('Card 1 of 12');
  await shot('first-card');

  const canvas = page.locator('#scene canvas');
  const bounds = await canvas.boundingBox();
  await canvas.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await page.waitForFunction(() => document.body.dataset.phase === 'browsing' &&
    document.querySelector('#announcement').textContent.includes('Card 2 of 12'));
  await expect(page.locator('#announcement')).toContainText('Card 2 of 12');
  await page.locator('#reveal-all').click();
  await phase('summary');
  await expect(page.locator('#result-grid .result-card')).toHaveCount(12);
  await shot('results');

  await page.locator('#primary').click();
  await phase('sealed');
  await expect(page.locator('#result-grid .result-card')).toHaveCount(0);
  await page.locator('#mode-toggle').click();
  await page.locator('#mode-menu [data-mode=normal]').click();
  await expect(page.locator('#results-count')).toHaveText(`${mainCount} cards`);
  await expect(page.locator('#card-total')).toContainText('1 / 40');
  expect(await page.evaluate(() => [
    localStorage.getItem('lifestitchr-packs-v2'),
    localStorage.getItem('stitch-collection'),
    localStorage.getItem('stitch-sound'),
  ])).toEqual(['{"legacy":"untouched"}', '{"placeholder/0":7}', 'true']);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await openPacks();
  await phase('sealed');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dragSeal(page);
  await page.locator('#reveal-all').click();
  await phase('summary');
  await shot('mobile-results');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  console.log(`PASS: ${mainCount} cards load; existing deck and local inventory persist; seal drag, card tap, Skip, next pack, and mobile layout work.`);
  await context.close();

  const failure = await browser.newPage();
  const bundled = await failure.request.get(origin + '/catalog-fallback.json');
  if (bundled.ok() && bundled.headers()['content-type']?.includes('application/json')) {
    const fallback = await browser.newPage();
    await fallback.route('**/api/cards', route => route.fulfill({ status: 502, body: '{}' }));
    await fallback.goto(origin + '/?mode=normal');
    await expect(fallback.locator('#catalog-status')).toBeVisible();
    await expect(fallback.locator('#grid .card-slot').first()).toBeVisible();
    await fallback.close();
  }
  await failure.route('**/api/cards', route => route.fulfill({ status: 502, body: '{}' }));
  await failure.route('**/catalog-fallback.json', route => route.fulfill({ status: 502, body: '{}' }));
  await failure.goto(origin + '/packs/');
  await expect(failure.locator('#error')).toContainText('could not be reached');
  await expect(failure.locator('#primary')).toBeDisabled();
  await failure.close();
} finally {
  await browser.close();
}
