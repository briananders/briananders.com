import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const goldenPath = '/posts/unique-stars/';

/** Loads the page, recording where it scrolls. */
async function loadStars(
  t: TestContext,
  { hash = '', matchingMedia = [] }: { hash?: string; matchingMedia?: string[] } = {},
): Promise<{ page: BrowserPage; scrolls: unknown[] }> {
  const scrolls: unknown[] = [];
  const page = await loadPage(t, {
    goldenPath,
    script: 'posts/unique-stars.ts',
    url: `http://localhost${goldenPath}${hash}`,
    matchingMedia,
    setup: (window) => {
      Object.assign(window, { scrollTo: (options: unknown) => scrolls.push(options) });
      Object.defineProperty(window.HTMLCanvasElement.prototype, 'getBoundingClientRect', {
        value: () => ({ top: 500 }),
      });
    },
  });
  return { page, scrolls };
}

/** Returns the step sizes offered for the current number of points. */
function offeredSteps({ document }: BrowserPage): number[] {
  return Array.from(document.querySelectorAll('answer-array option')).map((option) => Number(option.textContent));
}

/** Returns which numbered points, clockwise from the right, the drawn lines end at. */
function visitedPoints(page: BrowserPage, count: number): number[] {
  return page.context('#star').callsTo('lineTo').map(({ args }) => {
    const [x, y] = args.map(Number);
    const turn = Math.atan2(y - 500, x - 500) / (2 * Math.PI);
    return (Math.round(turn * count) + count) % count;
  });
}

describe('unique stars', () => {
  test('a five-pointed star is drawn one line per frame in a single stroke', async (t) => {
    const { page } = await loadStars(t);
    assert.equal(page.query('answer').textContent, '1 unique star');
    assert.deepEqual(offeredSteps(page), [2]);
    assert.deepEqual(visitedPoints(page, 5), [2]);
    page.runFrames(10);
    assert.deepEqual(visitedPoints(page, 5), [2, 4, 1, 3, 0]);
    assert.deepEqual(page.context('#star').callsTo('moveTo')[0].args, [1000, 500]);
    assert.equal(page.pendingFrames(), 0);
  });

  test('offers only steps that visit every point', async (t) => {
    const { page } = await loadStars(t);
    page.setValue('#n', '12');
    assert.deepEqual(offeredSteps(page), [5], 'steps sharing a factor with 12 close early');
    page.setValue('#n', '11');
    assert.deepEqual(offeredSteps(page), [2, 3, 4, 5]);
    assert.equal(page.query('answer').textContent, '4 unique stars');
  });

  test('six points make no star, so the canvas is cleared', async (t) => {
    const { page } = await loadStars(t);
    page.runFrames(10);
    page.context('#star').calls.length = 0;
    page.setValue('#n', '6');
    assert.equal(page.query('answer').textContent, '0 unique stars');
    assert.equal(page.query('answer-array').innerHTML, '');
    assert.deepEqual(page.context('#star').calls.map(({ method }) => method), ['clearRect']);
  });

  test('choosing another step abandons the current drawing and scrolls to the new one', async (t) => {
    const { page, scrolls } = await loadStars(t);
    page.setValue('#n', '7');
    page.runFrames(1);
    page.context('#star').calls.length = 0;
    page.setValue('answer-array select', '3');
    page.runFrames(10);
    assert.deepEqual(visitedPoints(page, 7), [3, 6, 2, 5, 1, 4, 0]);
    assert.deepEqual(scrolls, [{ top: 420, behavior: 'smooth' }]);
  });

  test('the arrows step by one and stop at five points', async (t) => {
    const { page } = await loadStars(t);
    const input = page.query<HTMLInputElement>('#n');
    page.query('#up-and-down button[value="-1"]').click();
    assert.equal(input.value, '5');
    page.query('#up-and-down button[value="1"]').click();
    page.query('#up-and-down button[value="1"]').click();
    assert.equal(input.value, '7');
    assert.deepEqual(offeredSteps(page), [2, 3]);
  });

  test('typing more than 20,000 points is corrected without calculating', async (t) => {
    const { page } = await loadStars(t);
    page.setValue('#n', '20001');
    assert.equal(page.query<HTMLInputElement>('#n').value, '20000');
    assert.deepEqual(offeredSteps(page), [2]);
  });

  test('a shared address opens its star, without smooth scrolling for reduced motion', async (t) => {
    const { page, scrolls } = await loadStars(t, {
      hash: '#3/7',
      matchingMedia: ['(prefers-reduced-motion: reduce)'],
    });
    assert.equal(page.query<HTMLInputElement>('#n').value, '7');
    page.context('#star').calls.length = 0;
    page.tick(10);
    page.runFrames(10);
    assert.deepEqual(visitedPoints(page, 7), [3, 6, 2, 5, 1, 4, 0]);
    assert.deepEqual(scrolls, [{ top: 420, behavior: 'instant' }]);
  });

  const limits: Array<[string, string]> = [['#2/5', '5'], ['#9999/20000', '20000']];
  limits.forEach(([hash, points]) => {
    test(`a shared address can use the limit of ${points} points`, async (t) => {
      const { page, scrolls } = await loadStars(t, { hash });
      page.tick(10);
      assert.equal(page.query<HTMLInputElement>('#n').value, points);
      assert.equal(scrolls.length, 1);
    });
  });

  const unlistedShapes: Array<[string, number, number[]]> = [
    ['#2/6', 6, [2, 4, 0]],
    ['#4/7', 7, [4, 1, 5, 2, 6, 3, 0]],
    ['#1/5', 5, [1, 2, 3, 4, 0]]
  ];
  unlistedShapes.forEach(([hash, points, visited]) => {
    test(`still draws ${hash}, although the step menu doesn't list it`, async (t) => {
      const { page } = await loadStars(t, { hash });
      // Drop the default star that shows until the shared one replaces it.
      page.context('#star').calls.length = 0;
      page.tick(10);
      page.runFrames(10);
      assert.deepEqual(visitedPoints(page, points), visited);
    });
  });

  const invalidHashes: Array<[string, string]> = [
    ['#main', 'another link on the page'],
    ['#3', 'no number of points'],
    ['#3/', 'an empty number of points'],
    ['#/7', 'an empty step'],
    ['#3/7/9', 'an extra part'],
    ['#a/7', 'a step that is not a number'],
    ['#3/b', 'a number of points that is not a number'],
    ['#2.5/7', 'a fractional step'],
    ['#-3/7', 'a negative step'],
    ['#1/4', 'fewer than 5 points'],
    ['#3/20001', 'more than 20,000 points'],
    ['#0/7', 'a step of zero'],
    ['#7/7', 'a step that never leaves the first point'],
    [`#${'9'.repeat(400)}/7`, 'a step too large to be a number']
  ];
  invalidHashes.forEach(([hash, reason]) => {
    test(`ignores ${hash.slice(0, 12)} in the address: ${reason}`, async (t) => {
      const { page, scrolls } = await loadStars(t, { hash });
      page.tick(10);
      page.runFrames(10);
      assert.equal(page.query<HTMLInputElement>('#n').value, '5');
      assert.deepEqual(visitedPoints(page, 5), [2, 4, 1, 3, 0], 'draws the default star once');
      assert.deepEqual(scrolls, []);
    });
  });

  test('does nothing on a page missing its controls', async (t) => {
    const page = await loadPage(t, { body: '<canvas id="star"></canvas>', script: 'posts/unique-stars.ts' });
    assert.equal(page.context('#star').calls.length, 0);
  });
});
