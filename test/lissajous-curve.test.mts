import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';

const FRAME_MS = 1000 / 30;
const page = { goldenPath: '/posts/lissajous-curve/', script: 'posts/lissajous-curve.ts' };

/**
 * Returns where a guide point sits on its circle, as the top left of its 5px square.
 * Both circles have a radius of 200, and angles start at 27 degrees.
 */
function pointOnCircle(centerX: number, centerY: number, degrees: number): [number, number] {
  const radians = (degrees * Math.PI) / 180;
  return [centerX + 200 * Math.cos(radians) - 2.5, centerY + 200 * Math.sin(radians) - 2.5];
}

/** Asserts that a drawn point is within the page's rounding to hundredths. */
function assertNear(actual: unknown[], expected: [number, number]): void {
  expected.forEach((value, axis) => {
    assert.ok(Math.abs(Number(actual[axis]) - value) <= 0.011, `${actual} should be near ${expected}`);
  });
}

describe('lissajous curve', () => {
  test('moves each guide point around its circle by its own step', async (t) => {
    const { context, query, tick } = await loadPage(t, page);
    const canvas = context('#lissajous-curve');
    const aStep = Number(query<HTMLInputElement>('#a-step').value);
    const bStep = Number(query<HTMLInputElement>('#b-step').value);
    tick(FRAME_MS + 1);

    const points = canvas.callsTo('fillRect').map((call) => call.args);
    [1, 2].forEach((step, index) => {
      assertNear(points[index * 2], pointOnCircle(750, 250, 27 + aStep * step));
      assertNear(points[index * 2 + 1], pointOnCircle(250, 750, 27 + bStep * step));
    });
  });

  test('draws both guide points at once and starts the curves on the second step', async (t) => {
    const { context, query, tick } = await loadPage(t, page);
    const canvas = context('#lissajous-curve');

    assert.equal(canvas.canvas.width, 1000);
    assert.equal(canvas.callsTo('fillRect').length, 2);
    assert.equal(canvas.callsTo('lineTo').length, 0, 'there is no previous point to draw from yet');

    const firstLeft = query('.ax-line').style.left;
    tick(FRAME_MS + 1);
    assert.equal(canvas.callsTo('lineTo').length, 2, 'one segment per curve');
    assert.notEqual(query('.ax-line').style.left, firstLeft);
  });

  test('joins each curve segment to the end of the previous one', async (t) => {
    const { context, tick } = await loadPage(t, page);
    const canvas = context('#lissajous-curve');
    tick(FRAME_MS + 1);
    tick(FRAME_MS + 1);

    const starts = canvas.callsTo('moveTo').map((call) => call.args);
    const ends = canvas.callsTo('lineTo').map((call) => call.args);
    assert.deepEqual(starts.slice(2, 4), ends.slice(0, 2));
  });

  test('changing a step clears the curves and restarts from the initial angle', async (t) => {
    const { context, setValue, tick } = await loadPage(t, page);
    const canvas = context('#lissajous-curve');
    tick(FRAME_MS + 1);
    const segmentsBefore = canvas.callsTo('lineTo').length;
    canvas.calls.length = 0;

    setValue('#a-step', '5');
    assert.deepEqual(
      canvas.callsTo('clearRect').slice(0, 2).map((call) => call.args),
      [[525, 525, 450, 450], [25, 25, 450, 450]],
    );

    assert.equal(segmentsBefore, 2);
    tick(FRAME_MS + 1);
    assert.equal(canvas.callsTo('lineTo').length, 0, 'the first step after a reset has no previous point');
  });
});
