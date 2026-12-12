import * as THREE from 'three';
import { expect } from '@playwright/test';

// Open a sealed pack with the same pointer gesture a player uses: grab the
// center of the top seal and pull it past the tear threshold.
export async function dragSeal(page, pack = page.locator('body')) {
  const scene = pack.locator('#scene');
  const bounds = await scene.boundingBox();
  if (!bounds) throw new Error('Pack scene is not visible');

  const aspect = bounds.width / bounds.height;
  const camera = new THREE.PerspectiveCamera(36, aspect, .1, 60);
  const distance = Math.max(7.5, 3.5 / (2 * Math.tan(THREE.MathUtils.degToRad(18)) * aspect));
  camera.position.set(0, .05, distance);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const seal = new THREE.Vector3(0, 1.75, .088)
    .applyEuler(new THREE.Euler(-.07, -.2, -.095))
    .project(camera);
  const x = bounds.x + (seal.x + 1) * bounds.width / 2;
  const y = bounds.y + (1 - seal.y) * bounds.height / 2;
  const unit = Math.min(bounds.width * .65, bounds.height * .48);
  const dx = -Math.ceil(unit * .93);

  await expect.poll(async () => {
    await page.mouse.move(x, y);
    return scene.evaluate(element => element.style.cursor);
  }).toBe('ew-resize');
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 12 });
  await page.mouse.up();
  await expect(pack).toHaveAttribute('data-phase', 'browsing', { timeout: 15000 });
}
