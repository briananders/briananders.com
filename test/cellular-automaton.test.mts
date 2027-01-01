import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const CENTER = 127;

/** Loads the page with a canvas 255 pixels wide, so each cell is one pixel, and draws the first image. */
async function loadAutomaton(t: TestContext, random?: () => number): Promise<BrowserPage> {
  const page = await loadPage(t, {
    goldenPath: '/posts/cellular-automaton/',
    script: 'posts/cellular-automaton.ts',
    random,
    setup: (window) => {
      Object.defineProperty(window.HTMLCanvasElement.prototype, 'getClientRects', {
        value: () => [{ width: 255 }],
      });
    },
  });
  page.runFrames(1, 40);
  return page;
}

/** Returns the live columns of one row in the latest image. */
function liveCells(page: BrowserPage, row: number): number[] {
  const { calls } = page.context();
  const start = calls.map(({ method }) => method).lastIndexOf('clearRect');
  return calls.slice(start + 1).filter(({ args }) => args[1] === row).map(({ args }) => Number(args[0]));
}

/** Changes a control and draws the restarted automaton. */
function changeAndDraw(page: BrowserPage, selector: string, value: string): void {
  page.setValue(selector, value);
  page.runFrames(1, 40);
}

describe('elementary cellular automaton', () => {
  test('rule 90 grows a Sierpinski triangle from one cell', async (t) => {
    const page = await loadAutomaton(t);
    const { canvas, callsTo } = page.context();
    assert.deepEqual([canvas.width, canvas.height], [255, 128]);
    assert.deepEqual([0, 1, 2, 3, 4].map((row) => liveCells(page, row).map((cell) => cell - CENTER)), [
      [0],
      [-1, 1],
      [-2, 2],
      [-3, -1, 1, 3],
      [-4, 4]
    ]);
    assert.deepEqual(callsTo('fillRect')[0].args, [CENTER, 0, 1, 1]);
  });

  test('rule 30 follows its own table', async (t) => {
    const page = await loadAutomaton(t);
    changeAndDraw(page, '#rule', '30');
    assert.deepEqual([1, 2, 3].map((row) => liveCells(page, row).map((cell) => cell - CENTER)), [
      [-1, 0, 1],
      [-2, -1, 2],
      [-3, -2, 0, 1, 2, 3]
    ]);
  });

  test('rows wrap around at the edges', async (t) => {
    // The first cell comes up live, and every later number leaves its cell dead.
    const numbers = [0.1];
    const page = await loadAutomaton(t, () => numbers.shift() ?? 0.9);
    page.query('#random-start').click();
    page.runFrames(1, 40);
    assert.deepEqual(liveCells(page, 0), [0]);
    assert.deepEqual(liveCells(page, 1), [1, 254]);
  });

  test('stays on the first image until scrolling is switched on', async (t) => {
    const page = await loadAutomaton(t);
    const { callsTo } = page.context();
    const images = callsTo('clearRect').length;
    page.runFrames(3, 40);
    assert.equal(callsTo('clearRect').length, images);

    page.query('#play').click();
    page.runFrames(1, 40);
    assert.deepEqual(liveCells(page, 0).map((cell) => cell - CENTER), [-1, 1], 'moved down one generation');
    page.runFrames(1, 10);
    assert.equal(callsTo('clearRect').length, images + 1, 'limited to 30 images a second');
    page.runFrames(1, 30);
    assert.deepEqual(liveCells(page, 0).map((cell) => cell - CENTER), [-2, 2]);
  });

  test('the rule arrows step to the neighboring rule', async (t) => {
    const page = await loadAutomaton(t);
    page.query('#rule-up-and-down button[value="1"]').click();
    page.runFrames(1, 40);
    assert.equal(page.query<HTMLInputElement>('#rule').value, '91');
    // Rule 91 also turns empty neighborhoods on.
    assert.equal(liveCells(page, 1)[0], 0);

    page.query('#rule-up-and-down button[value="-1"]').click();
    page.runFrames(1, 40);
    assert.deepEqual(liveCells(page, 1), [CENTER - 1, CENTER + 1]);
  });

  test('the rule arrows stop at 0 and 255', async (t) => {
    const page = await loadAutomaton(t);
    const input = page.query<HTMLInputElement>('#rule');

    changeAndDraw(page, '#rule', '254');
    page.query('#rule-up-and-down button[value="1"]').click();
    assert.equal(input.value, '255');
    page.query('#rule-up-and-down button[value="1"]').click();
    assert.equal(input.value, '255');

    changeAndDraw(page, '#rule', '1');
    page.query('#rule-up-and-down button[value="-1"]').click();
    assert.equal(input.value, '0');
    page.query('#rule-up-and-down button[value="-1"]').click();
    assert.equal(input.value, '0');
  });

  test('the height arrows resize the canvas between 1 and 255 rows', async (t) => {
    const page = await loadAutomaton(t);
    const input = page.query<HTMLInputElement>('#height');
    const { canvas } = page.context();

    /** Clicks a height arrow and lets the restart draw. */
    const step = (value: string): void => {
      page.query(`#height-up-and-down button[value="${value}"]`).click();
      page.runFrames(1, 40);
    };
    step('10');
    assert.equal(input.value, '138');
    assert.equal(canvas.height, 138);

    changeAndDraw(page, '#height', '250');
    step('10');
    assert.equal(input.value, '255');
    changeAndDraw(page, '#height', '5');
    step('-10');
    assert.equal(input.value, '1');
    assert.equal(canvas.height, 1);
  });

  test('a restart replaces the running animation', async (t) => {
    const page = await loadAutomaton(t);
    page.fire(page.window, 'resize');
    page.runFrames(2, 40);
    assert.equal(page.pendingFrames(), 1);
  });
});
