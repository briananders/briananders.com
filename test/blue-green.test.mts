import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const page = { goldenPath: '/posts/blue-green/', script: 'posts/blue-green.ts' };
/** Starts both channels at half brightness, 127. */
const startAtHalf = { ...page, random: () => 0 };

/**
 * Returns the swatch's color.
 */
function swatch({ query }: BrowserPage): string {
  return query('#canvas').style.backgroundColor;
}

/**
 * Returns the chart's blue and green excess.
 */
function chart({ query }: BrowserPage): string[] {
  return ['.blue', '.green'].map((selector) => query(`#chart ${selector}`).innerHTML);
}

describe('blue or green', () => {
  test('starts between half and full brightness on both channels', async (t) => {
    const draws = [0, 0.5];
    const loaded = await loadPage(t, { ...page, random: () => draws.shift() ?? 0 });
    assert.equal(swatch(loaded), 'rgb(0, 127, 191)');
    assert.deepEqual(chart(loaded), ['64', '0']);
  });

  test('answering blue adds green, and answering green adds blue', async (t) => {
    const loaded = await loadPage(t, startAtHalf);
    loaded.query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 159, 127)');
    assert.deepEqual(chart(loaded), ['0', '32']);
    assert.match(loaded.query('#chart .green').style.background, /green 16%, transparent 16%/);

    loaded.query('#green-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 159, 143)', 'changing your mind halves the step');
  });

  test('repeating an answer keeps the step, and it never drops below one', async (t) => {
    const loaded = await loadPage(t, startAtHalf);
    loaded.query('#blue-button').click();
    loaded.query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 191, 127)');

    // Six reversals: 16, 8, 4, 2, 1 and 1 again.
    ['green', 'blue', 'green', 'blue', 'green', 'blue'].forEach((color) => {
      loaded.query(`#${color}-button`).click();
    });
    assert.equal(swatch(loaded), 'rgb(0, 202, 148)');
  });

  test('once a channel is full, it takes away from the other one', async (t) => {
    const loaded = await loadPage(t, startAtHalf);
    const { query } = loaded;
    for (let click = 0; click < 4; click += 1) query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 255, 127)');
    query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 255, 95)');
    for (let click = 0; click < 4; click += 1) query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 255, 0)', 'channels stop at zero');
  });

  test('from white, each answer darkens the channel it names', async (t) => {
    // Just under 1 starts both channels at 254, one step from full.
    const loaded = await loadPage(t, { ...page, random: () => 0.9999 });
    const { query } = loaded;
    query('#blue-button').click();
    query('#green-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 255, 255)');
    query('#green-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 239, 255)');
    query('#green-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 223, 255)');
  });

  test('from white, answering blue removes blue', async (t) => {
    const loaded = await loadPage(t, { ...page, random: () => 0.9999 });
    loaded.query('#green-button').click();
    loaded.query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 255, 255)');
    loaded.query('#blue-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 255, 239)');
  });

  test('unsure reveals the result, and trying again starts over with full steps', async (t) => {
    const loaded = await loadPage(t, startAtHalf);
    const { query } = loaded;
    query('#blue-button').click();
    query('#green-button').click();
    query('#submit').click();
    assert.equal(query('.buttons').style.display, 'none');
    assert.equal(query('.reveal').style.display, '');

    query('#reset').click();
    assert.equal(query('.buttons').style.display, '');
    assert.equal(query('.reveal').style.display, 'none');
    assert.equal(swatch(loaded), 'rgb(0, 127, 127)');
    query('#green-button').click();
    assert.equal(swatch(loaded), 'rgb(0, 127, 159)');
  });

  test('picks no random color when animations are disabled', async (t) => {
    const loaded = await loadPage(t, { ...page, url: 'http://localhost/posts/blue-green/?disable-animations' });
    assert.equal(swatch(loaded), '');
  });
});
