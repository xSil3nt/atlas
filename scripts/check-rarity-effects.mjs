import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dragSeal } from './pack-test-helpers.mjs';

const tiers = ['Common', 'Peculiar', 'Exceptional', 'Ingenious'];
await mkdir('test-results/rarity', { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--use-gl=angle'] });
try {
  for (const reduced of [false, true]) {
    const context = await browser.newContext({
      viewport: { width: 1100, height: 850 },
      reducedMotion: reduced ? 'reduce' : 'no-preference',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && /shader/i.test(message.text())) errors.push(message.text());
    });
    await page.route('**/src/scene.js*', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace(
        'this.container = container;', 'this.container = container; window.testScene=this;',
      ) });
    });
    await page.route('**/packs/src/main.js*', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace(
        'draft=makePack(catalog);',
        "draft=['Common','Peculiar','Exceptional','Ingenious',...Array(8).fill('Common')].map(r=>catalog.find(c=>c.deck==='main'&&c.rarity===r));",
      ) });
    });
    await page.goto(process.env.PACK_TEST_URL || 'http://127.0.0.1:5174/packs/');
    await dragSeal(page);
    for (let i = 0; i < tiers.length; i++) {
      if (i) {
        await page.evaluate(() => window.testScene.next(1));
        await page.waitForFunction(index => window.testScene?.index === index &&
          document.body.dataset.phase === 'browsing', i);
      }
      const rarity = await page.evaluate(() => window.testScene.pack[window.testScene.index].rarity);
      expect(rarity).toBe(tiers[i]);
      await page.evaluate(() => {
        const scene = window.testScene;
        scene.cards[scene.index].userData.revealedAt = performance.now() - 400;
      });
      await page.waitForTimeout(80);
      const fx = await page.evaluate(() => {
        const scene = window.testScene;
        const card = scene.cards[scene.index];
        return {
          tier: card.userData.halo.material.uniforms.uTier.value,
          motion: card.userData.halo.material.uniforms.uMotion.value,
          halo: card.userData.halo.visible,
          others: scene.cards.every((other, index) => index === scene.index || !other.userData.halo.visible),
        };
      });
      expect(fx.tier).toBe(i);
      expect(fx.motion).toBe(reduced ? 0 : 1);
      expect(fx.others).toBe(true);
      expect(fx.halo).toBe(i > 0);
      await page.screenshot({ path: `test-results/rarity/${tiers[i].toLowerCase()}${reduced ? '-reduced' : ''}.png` });
    }
    if (!reduced) {
      await page.evaluate(() => {
        const scene = window.testScene;
        scene.renderer.setAnimationLoop(null);
        scene.renderer.render(scene.scene, scene.camera);
      });
      await page.screenshot({ path: 'test-results/rarity/art-with-effects.png', clip: { x: 475, y: 265, width: 150, height: 240 } });
      await page.evaluate(() => {
        const scene = window.testScene;
        scene.cards[scene.index].userData.halo.visible = false;
        scene.renderer.render(scene.scene, scene.camera);
      });
      await page.screenshot({ path: 'test-results/rarity/art-without-effects.png', clip: { x: 475, y: 265, width: 150, height: 240 } });
      await page.evaluate(() => window.testScene.renderer.setAnimationLoop(window.testScene.frame));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `test-results/rarity/ingenious-mobile${reduced ? '-reduced' : ''}.png` });
    await page.locator('#reveal-all').click();
    await expect(page.locator('#result-grid .result-card')).toHaveCount(12);
    expect(errors).toEqual([]);
    console.log(`PASS four official tiers, shader compile, active-card isolation, immediate advancement and ${reduced ? 'static reduced-motion finishes' : 'animated finishes'}.`);
    await context.close();
  }
} finally {
  await browser.close();
}
