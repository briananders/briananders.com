import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

// Rule 22 turns a cell on when exactly one of its right, lower and left
// neighbors is on and its upper neighbor is off.
const SIMPLE_RULE = '22';

/** Loads the page with a canvas 256 pixels wide, so each cell is one pixel. */
async function loadAutomaton(t: TestContext, random?: () => number): Promise<BrowserPage> {
  return loadPage(t, {
    goldenPath: '/posts/2d-automaton/',
    script: 'posts/2d-automaton.ts',
    random,
    setup: (window) => {
      Object.defineProperty(window.HTMLCanvasElement.prototype, 'getClientRects', {
        value: () => [{ width: 256 }],
      });
    },
  });
}

/** Returns the live cells of the latest image as [x, y]. */
function liveCells(page: BrowserPage): unknown[][] {
  const { calls } = page.context();
  const start = calls.map(({ method }) => method).lastIndexOf('clearRect');
  return calls.slice(start + 1).map(({ args }) => args.slice(0, 2));
}

describe('two-dimensional automaton', () => {
  test('grows from one center cell by the chosen rule', async (t) => {
    const page = await loadAutomaton(t);
    page.tick(100);
    page.setValue('#rule', SIMPLE_RULE);
    assert.deepEqual([page.context().canvas.width, page.context().canvas.height], [256, 256]);
    assert.deepEqual(liveCells(page), [[128, 128]]);
    page.runFrames(1, 70);
    assert.deepEqual(liveCells(page), [[127, 128], [128, 127], [129, 128]]);
    page.runFrames(1, 70);
    assert.deepEqual(liveCells(page), [[126, 128], [128, 126], [130, 128]]);
  });

  test('rules use all 16 combinations of four neighbors', async (t) => {
    const page = await loadAutomaton(t);
    // The first frame draws the starting cell.
    page.runFrames(2, 70);
    // The default rule turns a cell on beside any single live neighbor, so it grows in all four directions.
    assert.deepEqual(liveCells(page), [[127, 128], [128, 127], [128, 129], [129, 128]]);

    // Rule 256 sets only bit 8, which is a lone upper neighbor, so the cell moves down.
    page.setValue('#rule', '256');
    page.runFrames(1, 70);
    assert.deepEqual(liveCells(page), [[128, 129]]);
  });

  test('the highest rule bit keeps a cell with four live neighbors alive', async (t) => {
    const page = await loadAutomaton(t, () => 1);
    page.query<HTMLInputElement>('#rule').value = '32768';
    page.tick(100);
    page.query('#random-start').click();
    page.runFrames(1, 70);
    assert.equal(liveCells(page).length, 256 * 256);
  });

  test('neighborhoods wrap around the edges', async (t) => {
    const numbers = [1];
    const page = await loadAutomaton(t, () => numbers.shift() ?? 0);
    page.query<HTMLInputElement>('#rule').value = SIMPLE_RULE;
    page.tick(100);
    page.query('#random-start').click();
    assert.deepEqual(liveCells(page), [[0, 0]]);
    page.runFrames(1, 70);
    assert.deepEqual(liveCells(page), [[0, 255], [1, 0], [255, 0]]);
  });

  test('runs at 15 generations a second until play is unchecked', async (t) => {
    const page = await loadAutomaton(t);
    const { callsTo } = page.context();
    assert.ok(page.query<HTMLInputElement>('#play').checked);
    page.runFrames(1, 70);
    const drawn = callsTo('clearRect').length;
    page.runFrames(1, 30);
    assert.equal(callsTo('clearRect').length, drawn, 'too soon for the next generation');
    page.runFrames(1, 40);
    assert.equal(callsTo('clearRect').length, drawn + 1);

    page.query('#play').click();
    page.runFrames(3, 70);
    assert.equal(callsTo('clearRect').length, drawn + 1);
  });

  test('arrows jump between rules ending in 10110 and stop at the ends', async (t) => {
    const page = await loadAutomaton(t);
    const input = page.query<HTMLInputElement>('#rule');

    /** Clicks a rule arrow and returns the rule it lands on. */
    const step = (value: string): string => {
      page.tick(1);
      page.query(`#rule-up-and-down button[value="${value}"]`).click();
      return input.value;
    };
    assert.equal(step('1'), '10710');
    assert.equal(step('-1'), '10678');
    page.setValue('#rule', '65526');
    assert.equal(step('1'), '65535', 'there is no later match');
    assert.equal(step('1'), '65535', 'already at the highest rule');
    page.setValue('#rule', SIMPLE_RULE);
    assert.equal(step('-1'), '0', 'there is no earlier match');
    assert.equal(step('-1'), '0', 'already at the lowest rule');
  });

  test('a restart replaces the running animation', async (t) => {
    const page = await loadAutomaton(t);
    page.runFrames(1, 70);
    page.fire(page.window, 'resize');
    page.runFrames(1, 10);
    assert.equal(page.pendingFrames(), 1);
  });
});
