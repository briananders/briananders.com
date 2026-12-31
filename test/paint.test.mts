import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, loadStylesheet } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

/** Loads the page with a canvas displayed at 300 by 200. */
async function loadPaint(t: TestContext): Promise<BrowserPage> {
  const page = await loadPage(t, {
    goldenPath: '/posts/paint/',
    script: 'posts/paint.ts',
    setup: (window) => {
      const { prototype } = window.HTMLCanvasElement;
      Object.defineProperty(prototype, 'clientWidth', { get: () => 300 });
      Object.defineProperty(prototype, 'clientHeight', { get: () => 200 });
    },
  });
  // The page waits for its stylesheets, which jsdom doesn't fetch.
  page.document.querySelectorAll('link[href*=".css"]').forEach((link) => loadStylesheet(page, link));
  return page;
}

/** Sends a mouse event to the canvas. */
function mouse(page: BrowserPage, type: string, offsetX: number, offsetY: number, movementX = 0, movementY = 0): void {
  page.fire(page.query('#canvas'), type, { offsetX, offsetY, movementX, movementY });
}

describe('paint', () => {
  test('draws only while the button is held', async (t) => {
    const page = await loadPaint(t);
    const { canvas, calls, callsTo } = page.context();
    assert.deepEqual([canvas.width, canvas.height], [300, 200]);
    mouse(page, 'mousemove', 10, 10);
    assert.equal(calls.length, 0);

    mouse(page, 'mousedown', 20, 30);
    assert.deepEqual(callsTo('arc').at(-1)?.args.slice(0, 3), [20, 30, 2.5]);
    assert.equal(callsTo('fill').at(-1)?.fillStyle, 'black');

    page.fire(page.document.documentElement, 'mouseup');
    mouse(page, 'mousemove', 50, 50);
    assert.equal(callsTo('arc').length, 1);
  });

  test('joins each move to the previous position', async (t) => {
    const page = await loadPaint(t);
    const { callsTo } = page.context();
    mouse(page, 'mousedown', 20, 30);
    mouse(page, 'mousemove', 60, 45, 40, 15);
    assert.deepEqual(callsTo('moveTo').at(-1)?.args, [20, 30]);
    assert.deepEqual(callsTo('lineTo').at(-1)?.args, [60, 45]);
    assert.equal(callsTo('stroke').at(-1)?.lineWidth, 5);
  });

  test('the slider sets the brush size and its preview', async (t) => {
    const page = await loadPaint(t);
    const preview = page.query('main-stroke');
    assert.equal(preview.textContent?.trim(), '5px');
    page.setValue('#stroke-slider', '40');
    assert.equal(preview.dataset.stroke, '40');
    assert.equal(preview.textContent?.trim(), '40px');
    assert.equal(preview.getAttribute('style'), '--stroke: 40px');

    mouse(page, 'mousedown', 100, 100);
    assert.equal(page.context().callsTo('arc')[0].args[2], 20);
  });

  test('square brushes are centered on the cursor', async (t) => {
    const page = await loadPaint(t);
    page.setValue('#stroke-slider', '10');
    page.query('#square').click();
    mouse(page, 'mousedown', 100, 60);
    assert.deepEqual(page.context().callsTo('rect')[0].args, [95, 55, 10, 10]);
    assert.equal(page.context().callsTo('arc').length, 0);

    page.query('#circle').click();
    mouse(page, 'mousemove', 100, 60);
    assert.equal(page.context().callsTo('arc').length, 1);
  });

  test('a swatch changes the paint and the current color', async (t) => {
    const page = await loadPaint(t);
    assert.equal(page.query('main-color').dataset.color, 'black');
    assert.equal(page.document.querySelectorAll('.color-palette color-sample').length, 17);
    page.query('color-sample[data-color="nest-blue"]').click();
    assert.equal(page.query('main-color').dataset.color, 'nest-blue');

    mouse(page, 'mousedown', 10, 10);
    assert.equal(page.context().callsTo('fill').at(-1)?.fillStyle, '#00afd8');
    assert.equal(page.context().callsTo('stroke').at(-1)?.strokeStyle, '#00afd8');
  });

  test('swatches are styled in the color they paint', async (t) => {
    const { query, window } = await loadPaint(t);
    const swatch = query('color-sample[data-color="hot-pink"]');
    assert.equal(window.getComputedStyle(swatch).backgroundColor, 'rgb(216, 0, 178)');
  });

  test('resizing matches the canvas to its new display size', async (t) => {
    const page = await loadPaint(t);
    const { canvas } = page.context();
    Object.defineProperty(canvas, 'clientWidth', { value: 120 });
    page.fire(page.window, 'resize');
    assert.equal(canvas.width, 120);
  });
});
