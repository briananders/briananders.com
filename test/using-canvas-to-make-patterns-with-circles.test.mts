import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, loadStylesheet } from './helpers/browser-page.mts';
import type { BrowserPage, CanvasCall } from './helpers/browser-page.mts';

const FRAME_MS = 1000 / 60;

// Radius 5; fill rgb(128, 192, 224) at 25%; border rgb(224, 192, 128) at 75%;
// moving 25 right and 15 up per step.
const CIRCLE = [0, 0.25, 0, 0.5, 0.75, 0.75, 0.75, 0.5, 0, 0, 0.75, 0.35];

/** Loads the page with a canvas displayed at 200 by 100, drawing random numbers from a script and then 0.5. */
async function loadCanvasPage(t: TestContext, script: number[] = []): Promise<BrowserPage> {
  const queue = [...script];
  const page = await loadPage(t, {
    goldenPath: '/posts/using-canvas-to-make-patterns-with-circles/',
    script: 'posts/using-canvas-to-make-patterns-with-circles.ts',
    random: () => queue.shift() ?? 0.5,
    setup: (window) => {
      const { prototype } = window.HTMLCanvasElement;
      Object.defineProperty(prototype, 'clientWidth', { get: () => 200 });
      Object.defineProperty(prototype, 'clientHeight', { get: () => 100 });
    },
  });
  // The page waits for its stylesheets, which jsdom doesn't fetch.
  page.document.querySelectorAll('link[href*=".css"]').forEach((link) => loadStylesheet(page, link));
  return page;
}

/** Clicks the canvas at a displayed position, which is half its drawing position. */
function clickCanvas(page: BrowserPage, offsetX: number, offsetY: number): void {
  page.fire(page.query('#canvas'), 'click', { offsetX, offsetY });
}

/** Asserts that numbers match, allowing for float rounding. */
function assertClose(actual: number[], expected: number[]): void {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) < 1e-9, `${actual} should be ${expected}`);
  });
}

/** Returns the center of each circle drawn. */
function centers(page: BrowserPage): number[][] {
  return page.context().callsTo('arc').map(({ args }) => [Number(args[0]), Number(args[1])]);
}

/** Returns the last call that drew a circle's outline. */
function lastBorder(page: BrowserPage): CanvasCall | undefined {
  return page.context().callsTo('stroke').at(-1);
}

/** Returns the last call that filled a circle. */
function lastFill(page: BrowserPage): CanvasCall | undefined {
  return page.context().callsTo('fill').at(-1);
}

describe('patterns with circles', () => {
  test('sizes the canvas for high-density screens and stays idle until a click', async (t) => {
    const page = await loadCanvasPage(t);
    const { canvas, calls } = page.context();
    assert.deepEqual([canvas.width, canvas.height], [400, 200]);
    page.query('#pause-button').click();
    page.tick(FRAME_MS * 3);
    assert.equal(calls.length, 0, 'there is nothing to animate');
  });

  test('a click adds a circle there and moves it two steps per frame', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    clickCanvas(page, 50, 50);
    page.tick(FRAME_MS);
    const [first, second] = centers(page);
    assertClose(first, [125, 85]);
    assertClose(second, [150, 70]);
    page.tick(FRAME_MS);
    assert.equal(centers(page).length, 4);
  });

  test('a circle bounces off all four sides without leaving the canvas', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    clickCanvas(page, 50, 50);
    for (let frame = 0; frame < 40; frame += 1) page.tick(FRAME_MS);
    const path = centers(page);
    const directions = new Set<string>();
    path.forEach(([x, y], index) => {
      assert.ok(x >= 5 && x <= 395 && y >= 5 && y <= 195, `(${x}, ${y}) is inside`);
      if (index > 0) directions.add(`${Math.sign(x - path[index - 1][0])},${Math.sign(y - path[index - 1][1])}`);
    });
    assert.equal(directions.size, 4, 'it moved along both diagonals, both ways');
    assert.ok(Math.max(...path.map(([, y]) => y)) > 180, 'it reaches the bottom before turning back');
    // From y = 100, the sixth step reaches 10 and the seventh turns back.
    assertClose(path.slice(5, 7).map(([, y]) => y), [10, 25]);
  });

  test('fill and border styles choose the colors', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    clickCanvas(page, 50, 50);

    /** Selects styles and redraws in place. */
    const redraw = (fill: string, border: string): void => {
      page.setValue('#fill-style', fill);
      page.setValue('#border-style', border);
      page.context().calls.length = 0;
      page.query('#erase-button').click();
    };

    redraw('no-fill', 'border-white');
    assert.equal(lastFill(page)?.fillStyle, 'rgba(0,0,0,0)');
    assert.equal(lastBorder(page)?.strokeStyle, 'rgba(255,255,255,1)');
    redraw('fill-gray', 'border-gray');
    assert.equal(lastFill(page)?.fillStyle, 'rgba(181,181,181,1)');
    assert.equal(lastBorder(page)?.strokeStyle, 'rgba(181,181,181,1)');
    redraw('fill-color', 'border-color');
    assert.equal(lastFill(page)?.fillStyle, 'rgba(128,192,224,1)');
    assert.equal(lastBorder(page)?.strokeStyle, 'rgba(224,192,128,1)');
    redraw('epileptic', 'epileptic');
    assert.equal(lastFill(page)?.fillStyle, 'rgba(192,192,192,1)', 'freshly random channels');
    assert.equal(lastBorder(page)?.strokeStyle, 'rgba(192,192,192,1)');
    redraw('no-fill', 'no-border');
    assert.equal(lastBorder(page), undefined);
  });

  test('transparency switches between solid and each circle\'s own opacity', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    clickCanvas(page, 50, 50);
    page.setValue('#fill-style', 'fill-color');
    page.query('#alpha-fill').click();
    page.query('#alpha-border').click();
    page.query('#erase-button').click();
    assert.equal(lastFill(page)?.fillStyle, 'rgba(128,192,224,0.25)');
    assert.equal(lastBorder(page)?.strokeStyle, 'rgba(224,192,128,0.75)');

    page.query('#alpha-fill').click();
    page.query('#alpha-border').click();
    page.query('#erase-button').click();
    assert.equal(lastFill(page)?.fillStyle, 'rgba(128,192,224,1)');
    assert.equal(lastBorder(page)?.strokeStyle, 'rgba(224,192,128,1)');
  });

  test('the space bar pauses and resumes without scrolling the page', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    const button = page.query('#pause-button');
    clickCanvas(page, 50, 50);
    page.tick(FRAME_MS);

    assert.ok(page.fire(page.document, 'keydown', { key: ' ' }).defaultPrevented);
    assert.ok(button.classList.contains('paused'));
    // The step that was already scheduled still runs, then nothing more.
    page.tick(FRAME_MS);
    const drawnWhenPaused = centers(page).length;
    page.tick(FRAME_MS * 5);
    assert.equal(centers(page).length, drawnWhenPaused);

    button.click();
    assert.equal(button.classList.contains('paused'), false);
    page.tick(FRAME_MS);
    assert.equal(centers(page).length, drawnWhenPaused + 2);
  });

  test('Escape removes every circle and stops', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    clickCanvas(page, 50, 50);
    page.tick(FRAME_MS);
    const { calls } = page.context();
    calls.length = 0;
    page.fire(page.document, 'keydown', { key: 'Escape' });
    assert.deepEqual(calls.map(({ method, args }) => [method, args]), [['clearRect', [0, 0, 400, 200]]]);
    page.tick(FRAME_MS * 3);
    assert.equal(centers(page).length, 0);

    clickCanvas(page, 50, 50);
    page.tick(FRAME_MS);
    assert.equal(centers(page).length, 2, 'the next click starts over with one');
  });

  test('fast mode schedules steps without a frame delay', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    const scheduled: Array<{ step: () => void; delay: number }> = [];
    Object.assign(page.window, {
      setTimeout: (step: () => void, delay: number) => scheduled.push({ step, delay }),
    });
    page.query('#fast-slow').click();
    clickCanvas(page, 50, 50);
    scheduled[0].step();
    page.query('#fast-slow').click();
    scheduled[1].step();
    assert.deepEqual(scheduled.map(({ delay }) => delay), [0, 0, FRAME_MS]);
  });

  test('resizing keeps the circles and never wipes their trails between steps', async (t) => {
    const page = await loadCanvasPage(t, CIRCLE);
    clickCanvas(page, 50, 50);
    page.tick(FRAME_MS);
    assert.equal(page.context().callsTo('clearRect').length, 0);
    page.fire(page.window, 'resize');
    assertClose(centers(page).at(-1) ?? [], [150, 70]);
    assert.equal(page.context().callsTo('arc').at(-1)?.args[2], 5);
  });
});
