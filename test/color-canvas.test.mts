import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';

const page = { goldenPath: '/posts/color-canvas/', script: 'posts/color-canvas.ts' };

describe('color canvas', () => {
  test('paints one square per red and green value for the current blue', async (t) => {
    const { context, query } = await loadPage(t, page);
    const squares = context().callsTo('fillRect');
    const blue = query<HTMLInputElement>('#blue-slider').value;

    assert.equal(squares.length, 257 * 257);
    assert.equal(squares[0].fillStyle, `rgb(0,0,${blue})`);
    assert.deepEqual(squares[258].args, [1, 1, 1, 1]);
    assert.equal(squares[258].fillStyle, `rgb(1,1,${blue})`);
  });

  test('redraws only when the blue value changes', async (t) => {
    const { context, setValue } = await loadPage(t, page);
    const canvas = context();
    setValue('#blue-slider', '40');
    assert.equal(canvas.calls.at(-1)?.fillStyle, 'rgb(256,256,40)');

    canvas.calls.length = 0;
    setValue('#blue-slider', '40');
    assert.equal(canvas.calls.length, 0);
  });

  test('play steps blue each frame, reverses at the maximum and pauses', async (t) => {
    const { pendingFrames, query, runFrames, setValue } = await loadPage(t, page);
    const slider = query<HTMLInputElement>('#blue-slider');
    const button = query('#play-pause');
    setValue('#blue-slider', '254');

    button.click();
    assert.ok(button.classList.contains('pause'));
    assert.equal(slider.value, '255');
    runFrames(2);
    assert.equal(slider.value, '255', 'reaches 256, then comes back down');

    button.click();
    assert.ok(button.classList.contains('play'));
    runFrames(1);
    assert.equal(slider.value, '255');
    assert.equal(pendingFrames(), 0);
  });
});
