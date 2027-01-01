import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const FRAME_MS = 1000 / 30;
const TAIL = 13;

/** Loads the page with a canvas displayed at 100 by 60, which gives it 13 lanes. */
async function loadRain(t: TestContext, random: () => number): Promise<BrowserPage> {
  return loadPage(t, {
    goldenPath: '/posts/raining-light-effect/',
    script: 'posts/raining-light-effect.ts',
    random,
    setup: (window) => {
      const { prototype } = window.HTMLCanvasElement;
      Object.defineProperty(prototype, 'clientWidth', { get: () => 100, configurable: true });
      Object.defineProperty(prototype, 'clientHeight', { get: () => 60, configurable: true });
    },
  });
}

/** Returns the opacity of the dots drawn since the calls were last emptied. */
function opacities(page: BrowserPage): number[] {
  return page.context().callsTo('fill').map(({ fillStyle }) => {
    const match = /^rgba\(255,255,255,(.+)\)$/.exec(String(fillStyle));
    assert.ok(match, `${fillStyle} is a white`);
    return Number(match[1]);
  });
}

/** Empties the recorded calls, then advances one step. */
function step(page: BrowserPage): void {
  page.context().calls.length = 0;
  page.tick(FRAME_MS);
}

describe('raining light effect', () => {
  test('a drop leads with a full-brightness dot and an evenly fading tail', async (t) => {
    const page = await loadRain(t, () => 0);
    const { canvas, callsTo } = page.context();
    assert.deepEqual([canvas.width, canvas.height], [200, 120]);
    assert.deepEqual(callsTo('arc')[0].args.slice(0, 3), [9, 9, 6]);
    callsTo('arc').forEach(({ args }, index) => {
      assert.equal(args[1], 9 - 15 * index, 'each tail dot sits above the one before');
    });
    opacities(page).forEach((opacity, index) => {
      assert.ok(Math.abs(opacity - (1 - index / TAIL)) < 1e-9);
    });
    assert.equal(callsTo('fill').length, TAIL);
  });

  test('a drop falls one row per step, clearing only its own lane', async (t) => {
    const page = await loadRain(t, () => 0);
    step(page);
    assert.deepEqual(page.context().callsTo('arc')[0].args.slice(0, 2), [9, 23]);
    assert.deepEqual(page.context().callsTo('clearRect').map(({ args }) => args), [[3, 0, 12, 120]]);
  });

  test('a finished drop fades out in place, then frees its lane for another', async (t) => {
    const page = await loadRain(t, () => 0);
    // The shortest drop falls five rows.
    for (let row = 2; row <= 5; row += 1) step(page);
    const restingPlace = 14 * 5 - 5;
    assert.equal(page.context().callsTo('arc').at(-TAIL)?.args[1], restingPlace);

    let brightest = 1;
    for (let fade = 2; fade <= TAIL; fade += 1) {
      step(page);
      assert.equal(page.context().callsTo('arc')[0].args[1], restingPlace);
      assert.ok(opacities(page)[0] < brightest, 'it keeps getting dimmer');
      [brightest] = opacities(page);
    }
    assert.ok(Math.abs(brightest) < 1e-9);

    assert.equal(page.context().callsTo('arc').at(-TAIL)?.args[1], 9, 'the next drop starts at the top');
  });

  test('drops fall in different lanes at the same time', async (t) => {
    const numbers = [0, 0.9, 0.5, 0.9];
    const page = await loadRain(t, () => numbers.shift() ?? 0);
    step(page);
    const leaders = page.context().callsTo('arc').filter((_call, index) => index % TAIL === 0);
    // Lane 6 is centered at 14 * 7 - 5.
    assert.deepEqual(leaders.map(({ args }) => args.slice(0, 2)).sort(), [[9, 23], [93, 9]]);
  });

  test('resizing spreads new drops across the new width', async (t) => {
    const numbers = [0, 0.9];
    const page = await loadRain(t, () => numbers.shift() ?? 0.99);
    Object.defineProperty(page.query('#canvas'), 'clientWidth', { value: 400 });
    page.fire(page.window, 'resize');
    assert.equal(page.context().canvas.width, 800);
    step(page);
    const positions = page.context().callsTo('arc').map(({ args }) => Number(args[0]));
    assert.equal(Math.max(...positions), 14 * 56 - 6, 'the last of 56 lanes ends inside the new right edge');
  });

  test('does nothing on a page without the canvas', async (t) => {
    const page = await loadPage(t, { body: '<p>No canvas</p>', script: 'posts/raining-light-effect.ts' });
    page.tick(FRAME_MS * 5);
    assert.equal(page.document.body.innerHTML, '<p>No canvas</p>');
  });
});
