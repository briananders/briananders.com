import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

/** Loads the page with a canvas 240 pixels wide, so each cell is ten, drawing from scripted random numbers. */
async function loadStatic(t: TestContext, numbers: number[]): Promise<BrowserPage> {
  return loadPage(t, {
    goldenPath: '/posts/canvas-static/',
    script: 'posts/canvas-static.ts',
    random: () => numbers.shift() ?? 0,
    setup: (window) => {
      Object.defineProperty(window.HTMLCanvasElement.prototype, 'getClientRects', {
        value: () => [{ width: 240 }],
      });
    },
  });
}

/** Returns the label of each graph column. */
function labels({ document }: BrowserPage): Array<string | null> {
  return Array.from(document.querySelectorAll('#graph column')).map((column) => column.textContent);
}

describe('canvas static', () => {
  test('lights a random cell, then dims the whole canvas slightly', async (t) => {
    const page = await loadStatic(t, [0.5, 0.25]);
    const { canvas, callsTo } = page.context();
    assert.deepEqual([canvas.width, canvas.height], [240, 240]);
    const [cell, wash] = callsTo('fillRect');
    assert.deepEqual(cell.args, [120, 60, 10, 10]);
    assert.equal(cell.fillStyle, 'rgba(255,255,255,1)');
    assert.deepEqual(wash.args, [0, 0, 240, 240]);
    assert.equal(wash.fillStyle, 'rgba(33,33,33,0.005)');
  });

  test('keeps lighting cells 480 times a second', async (t) => {
    const page = await loadStatic(t, []);
    const { callsTo } = page.context();
    assert.equal(callsTo('fillRect').length, 2);
    page.tick(1);
    assert.equal(callsTo('fillRect').length, 2, 'too soon for another');
    for (let cell = 0; cell < 48; cell += 1) page.tick(1000 / 480);
    assert.equal(callsTo('fillRect').length, 2 * 49, '48 more in a tenth of a second');
  });

  test('graphs how often each of 24 columns has come up', async (t) => {
    // The first two numbers place a cell, and the third picks column 0.
    const page = await loadStatic(t, [0, 0, 0]);
    assert.equal(labels(page).length, 24);
    assert.equal(labels(page)[0], '100%');
    assert.equal(labels(page)[1], '0%');
    assert.equal(page.query('#graph column').style.paddingBottom, '100%');
  });

  test('updates every column\'s share after each pick', async (t) => {
    const page = await loadStatic(t, [0, 0, 0, 0.5, 0.5, 0.5]);
    page.tick(2.5);
    const shares = labels(page).map((label) => Number.parseFloat(label ?? ''));
    assert.deepEqual([shares[0], shares[12]], [50, 50]);
    page.tick(2);
    const [first] = labels(page);
    assert.equal(first, '66.67%');
  });
});
