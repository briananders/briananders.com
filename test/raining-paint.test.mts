import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, loadStylesheet } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const goldenPath = '/posts/raining-paint/';
const SPAWN_MS = 500;
// rgb(64, 128, 0), radius 27.5, falling 3 a frame, halfway across.
const DROP = [0.25, 0.5, 0, 0.5, 0.5, 0.5];

/** Loads the page with a small canvas, dropping identical circles. */
async function loadPaintRain(t: TestContext, { width = 100, search = '' } = {}): Promise<BrowserPage> {
  let next = 0;
  const page = await loadPage(t, {
    goldenPath,
    script: 'posts/raining-paint.ts',
    url: `http://localhost${goldenPath}${search}`,
    random: () => {
      const value = DROP[next % DROP.length];
      next += 1;
      return value;
    },
    setup: (window) => {
      const { prototype } = window.HTMLCanvasElement;
      Object.defineProperty(prototype, 'clientWidth', { get: () => width, configurable: true });
      Object.defineProperty(prototype, 'clientHeight', { get: () => 40 });
    },
  });
  // The page waits for its stylesheets, which jsdom doesn't fetch.
  page.document.querySelectorAll('link[href*=".css"]').forEach((link) => loadStylesheet(page, link));
  return page;
}

describe('raining paint', () => {
  test('drops a circle from above the canvas every half second', async (t) => {
    const page = await loadPaintRain(t);
    const { callsTo } = page.context();
    page.runFrames(1, SPAWN_MS - 1);
    assert.equal(callsTo('arc').length, 0);
    page.runFrames(1, 1);
    assert.deepEqual(callsTo('arc')[0].args.slice(0, 3), [50, -47, 27.5]);
    assert.equal(callsTo('fill')[0].fillStyle, 'rgb(64, 128, 0)');
    page.runFrames(1, 1);
    assert.equal(callsTo('arc')[1].args[1], -44);
  });

  test('new drops are gray while color is off', async (t) => {
    const page = await loadPaintRain(t);
    page.query('input[name=color]').click();
    page.runFrames(1, SPAWN_MS);
    assert.equal(page.context().callsTo('fill')[0].fillStyle, 'rgb(64, 64, 64)');
    page.query('input[name=color]').click();
    page.runFrames(1, SPAWN_MS);
    const colors = page.context().callsTo('fill').slice(1).map(({ fillStyle }) => fillStyle);
    assert.deepEqual(colors, ['rgb(64, 64, 64)', 'rgb(64, 128, 0)'], 'falling drops keep their color');
  });

  test('limits drops by width and replaces those that fall off the bottom', async (t) => {
    const page = await loadPaintRain(t, { width: 10 });
    const { calls, callsTo } = page.context();
    page.runFrames(1, SPAWN_MS * 5);
    assert.equal(callsTo('arc').length, 2, 'one per five pixels');

    // A drop is gone once its top edge passes y = 40, at y = 70: 40 frames in all.
    page.runFrames(39, 1);
    calls.length = 0;
    page.runFrames(1, 1);
    assert.equal(callsTo('arc').length, 0);
    page.runFrames(1, SPAWN_MS);
    assert.equal(callsTo('arc').length, 1);
  });

  test('resizing matches the canvas to its display size', async (t) => {
    const page = await loadPaintRain(t);
    const { canvas } = page.context();
    assert.deepEqual([canvas.width, canvas.height], [100, 40]);
    Object.defineProperty(canvas, 'clientWidth', { value: 60 });
    page.fire(page.window, 'resize');
    assert.equal(canvas.width, 60);
  });

  test('draws nothing when animations are disabled', async (t) => {
    const page = await loadPaintRain(t, { search: '?disable-animations' });
    page.runFrames(3, SPAWN_MS);
    assert.equal(page.context().calls.length, 0);
  });
});
