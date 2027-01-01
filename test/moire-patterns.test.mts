import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const COLORS = ['red', 'green', 'blue'];

interface Layout {
  height: number;
}

/**
 * Loads a moiré page whose pattern containers have a fixed, adjustable height.
 */
async function loadMoire(
  t: TestContext,
  slug: string,
  body?: string,
): Promise<{ page: BrowserPage; layout: Layout }> {
  const layout = { height: 20 };
  let source: { goldenPath?: string; body?: string } = { goldenPath: `/posts/${slug}/` };
  if (body !== undefined) source = { body };
  const page = await loadPage(t, {
    ...source,
    script: `posts/${slug}.ts`,
    setup: (window) => {
      Object.defineProperty(window.Element.prototype, 'clientHeight', { get: () => layout.height });
    },
  });
  return { page, layout };
}

/**
 * Counts the lines drawn in a pattern.
 */
function lineCount(page: BrowserPage, selector: string): number {
  return page.document.querySelectorAll(`${selector} > .line`).length;
}

/**
 * Returns a slider's value, rounded to its step because jsdom keeps the raw sum.
 */
function sliderValue(page: BrowserPage, selector: string): number {
  return Number(Number(page.query<HTMLInputElement>(selector).value).toFixed(1));
}

describe('moiré patterns', () => {
  test('fills both patterns with alternating lines for the measured height', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns');
    assert.equal(lineCount(page, '#control'), 10);
    assert.equal(lineCount(page, '#variant'), 10);
    assert.equal(page.query('#control').style.getPropertyValue('--height'), '20');
  });

  test('thicker lines need fewer of them', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns');
    page.setValue('#thickness', '2');
    assert.equal(lineCount(page, '#variant'), 5);
    assert.equal(page.query('#variant').style.getPropertyValue('--height'), '10');
    assert.equal(page.query('#canvas').style.getPropertyValue('--thickness'), '2px');
    assert.equal(page.query('#thickness-value').innerText, '2');
  });

  test('the rotation slider turns the pattern without starting the animation', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns');
    page.setValue('#rotation', '45');
    assert.equal(page.query('#canvas').style.getPropertyValue('--rotation'), '45deg');
    assert.equal(page.query('#rotation-value').innerText, '45');
    assert.equal(page.pendingFrames(), 0);
  });

  test('play turns the pattern a tenth of a degree per frame until paused', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns');
    const button = page.query('#play-pause');
    button.click();
    assert.ok(button.classList.contains('pause') && !button.classList.contains('play'));
    page.runFrames(2);
    assert.equal(sliderValue(page, '#rotation'), 0.3);

    button.click();
    assert.ok(button.classList.contains('play') && !button.classList.contains('pause'));
    page.runFrames(3);
    assert.equal(sliderValue(page, '#rotation'), 0.3);
    assert.equal(page.pendingFrames(), 0);
  });

  test('turns back at 90 degrees', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns');
    const slider = page.query<HTMLInputElement>('#rotation');
    page.query('#play-pause').click();
    slider.value = '89.9';
    page.runFrames(1);
    assert.equal(sliderValue(page, '#rotation'), 90);
    page.runFrames(2);
    assert.equal(sliderValue(page, '#rotation'), 89.8);
  });

  test('changing thickness mid-animation keeps it playing', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns');
    page.query('#play-pause').click();
    page.setValue('#thickness', '3');
    page.runFrames(2);
    assert.equal(sliderValue(page, '#rotation'), 0.3);
    assert.equal(page.pendingFrames(), 1);
  });

  test('redraws for the new height on resize and rotation of the device', async (t) => {
    const { page, layout } = await loadMoire(t, 'moire-patterns');
    layout.height = 8;
    page.fire(page.window, 'resize');
    assert.equal(lineCount(page, '#control'), 4);
    layout.height = 12;
    page.fire(page.window, 'orientationchange');
    assert.equal(lineCount(page, '#control'), 6);
  });

  test('draws nothing when the controls are missing', async (t) => {
    const { page } = await loadMoire(t, 'moire-patterns', '<div id="control"></div>');
    assert.equal(lineCount(page, '#control'), 0);
  });
});

describe('moiré pattern colors', () => {
  test('fills each color with a line every two pixels', async (t) => {
    const { page } = await loadMoire(t, 'moire-pattern-colors');
    COLORS.forEach((color) => {
      assert.equal(lineCount(page, `#variant-${color}`), 10);
      assert.equal(page.query(`#variant-${color}`).style.getPropertyValue('--height'), '20');
    });
  });

  test('each color turns at its own speed', async (t) => {
    const { page } = await loadMoire(t, 'moire-pattern-colors');
    COLORS.forEach((color) => page.query(`[data-controller=${color}] button`).click());
    page.runFrames(1);
    const rotations = COLORS.map((color) => sliderValue(page, `[data-controller=${color}] input`));
    assert.deepEqual(rotations, [0.2, 0.4, 0.6]);
  });

  test('pausing one color leaves the others turning', async (t) => {
    const { page } = await loadMoire(t, 'moire-pattern-colors');
    const red = page.query('[data-controller=red] button');
    red.click();
    page.query('[data-controller=blue] button').click();
    assert.ok(red.classList.contains('pause'));
    red.click();
    assert.ok(red.classList.contains('play'));
    page.runFrames(1);
    assert.equal(sliderValue(page, '[data-controller=red] input'), 0.1);
    assert.equal(sliderValue(page, '[data-controller=blue] input'), 0.6);
  });

  test('a slider turns only its own color', async (t) => {
    const { page } = await loadMoire(t, 'moire-pattern-colors');
    page.setValue('[data-controller=green] input', '30');
    assert.equal(page.query('#variant-green').style.getPropertyValue('--rotation'), '30deg');
    assert.equal(page.query('[data-controller=green] .rotation-value').innerText, '30');
    assert.equal(page.query('#variant-red').style.getPropertyValue('--rotation'), '0deg');
  });

  test('refills every color on resize', async (t) => {
    const { page, layout } = await loadMoire(t, 'moire-pattern-colors');
    layout.height = 6;
    page.fire(page.window, 'resize');
    COLORS.forEach((color) => assert.equal(lineCount(page, `#variant-${color}`), 3));
  });

  test('skips colors the page does not include', async (t) => {
    const controls = '<button class="play-pause"></button><i class="rotation-value"></i><input type="range">';
    const { page } = await loadMoire(
      t,
      'moire-pattern-colors',
      `<div data-controller="green">${controls}</div><div id="variant-green"></div><div id="variant-red"></div>`,
    );
    assert.equal(lineCount(page, '#variant-green'), 10);
    assert.equal(lineCount(page, '#variant-red'), 0);
  });

  test('reports a color whose controls are incomplete', async (t) => {
    await assert.rejects(
      loadMoire(t, 'moire-pattern-colors', '<div data-controller="red"></div><div id="variant-red"></div>'),
      /Missing required moire variant control elements/,
    );
  });
});
