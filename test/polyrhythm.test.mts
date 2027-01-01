import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, loadStylesheet } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';
import { installWebAudio } from './helpers/web-audio.mts';
import type { RecordingAudioContext, RecordingOscillator } from './helpers/web-audio.mts';

const STEP_MS = 5;
const CIRCLES = 20;
const LEAD_TONE = 1760;

interface Polyrhythm {
  page: BrowserPage;
  audio: RecordingAudioContext[];
}

/**
 * Loads the page and reports every stylesheet as loaded, which the script waits for.
 */
async function loadPolyrhythm(
  t: TestContext,
  audioName = 'AudioContext',
  initialState = 'running',
): Promise<Polyrhythm> {
  let audio: RecordingAudioContext[] = [];
  const page = await loadPage(t, {
    goldenPath: '/posts/polyrhythm/',
    script: 'posts/polyrhythm.ts',
    setup: (window) => {
      audio = installWebAudio(window, audioName, initialState);
    },
  });
  page.document.querySelectorAll('link[href*=".css"]').forEach((link) => loadStylesheet(page, link));
  return { page, audio };
}

/**
 * Advances the animation until the fastest circle has hit a wall `count` times.
 */
function runUntilLeadTone({ page, audio }: Polyrhythm, count: number): RecordingOscillator {
  const { calls } = page.context();
  for (let step = 0; step < 4000; step += 1) {
    const leads = audio[0].oscillators.filter((oscillator) => oscillator.frequency.value === LEAD_TONE);
    if (leads.length === count) return leads[count - 1];
    // Only the latest frame matters, so older ones are dropped to save memory.
    calls.length = 0;
    page.tick(STEP_MS);
  }
  return assert.fail(`the fastest circle never hit a wall ${count} times`);
}

/**
 * Returns the height of every circle in the latest frame, in drawing order.
 */
function latestHeights(page: BrowserPage): number[] {
  return page.context().callsTo('arc').slice(-CIRCLES).map((call) => Number(call.args[1]));
}

describe('polyrhythm', () => {
  test('draws nothing until play is pressed, then hides the button', async (t) => {
    const { page, audio } = await loadPolyrhythm(t);
    const canvas = page.context();
    assert.equal(canvas.canvas.width, 1000);
    assert.equal(canvas.canvas.height, 1000);
    assert.equal(canvas.calls.length, 0);

    page.query('#play').click();
    assert.equal(audio.length, 1);
    assert.equal(canvas.callsTo('arc').length, CIRCLES);
    assert.equal(page.query('#play').style.display, 'none');
  });

  test('lays the circles out evenly across the canvas, shaded dark to light', async (t) => {
    const { page } = await loadPolyrhythm(t);
    page.query('#play').click();
    // Circles are drawn right to left.
    const columns = page.context().callsTo('arc').map((call) => Number(call.args[0])).reverse();
    const gaps = columns.slice(1).map((x, index) => x - columns[index]);

    gaps.forEach((gap) => assert.ok(Math.abs(gap - gaps[0]) < 1e-9));
    assert.ok(Math.abs(columns[0] + columns[CIRCLES - 1] - 1000) < 1e-9, 'the row is centered');
    const strokes = page.context().callsTo('stroke').map((call) => call.strokeStyle);
    assert.equal(strokes.at(-1), 'rgba(205,72,0,1)');
    assert.equal(strokes[0], `rgba(243,${72 + (55 / 20) * 19},${(23 / 20) * 19},1)`);
  });

  test('moves the last circle twice as fast as the first', async (t) => {
    const { page } = await loadPolyrhythm(t);
    page.query('#play').click();
    page.tick(STEP_MS);
    const heights = page.context().callsTo('arc').map((call) => Number(call.args[1]));
    const fastest = heights[CIRCLES] - heights[0];
    const slowest = heights[CIRCLES * 2 - 1] - heights[CIRCLES - 1];

    assert.ok(slowest > 0);
    assert.ok(Math.abs(fastest / slowest - 2) < 1e-9);
  });

  test('plays a fading tone when a circle hits the bottom, then stops it', async (t) => {
    const loaded = await loadPolyrhythm(t);
    const { page, audio } = loaded;
    page.query('#play').click();
    const tone = runUntilLeadTone(loaded, 1);
    const [context] = audio;
    const [gain] = context.gains;

    assert.equal(context.oscillators.length, 1, 'the fastest circle arrives first');
    assert.equal(tone.type, 'sine');
    assert.deepEqual(tone.outputs, [gain]);
    assert.deepEqual(gain.outputs, [context.destination]);
    const startedAt = tone.startedAt ?? 0;
    assert.deepEqual(gain.gain.scheduled, [
      { method: 'setValueAtTime', value: 0.1, time: startedAt },
      { method: 'linearRampToValueAtTime', value: 0, time: startedAt + 2 }
    ]);

    page.tick(2099);
    assert.equal(tone.stoppedAt, null, 'still fading');
    page.tick(1);
    assert.notEqual(tone.stoppedAt, null);
  });

  test('flashes a circle white when it bounces and fades it back within a second', async (t) => {
    const loaded = await loadPolyrhythm(t);
    const { page } = loaded;
    const canvas = page.context();
    page.query('#play').click();
    const baseColor = canvas.callsTo('stroke')[0].strokeStyle;
    runUntilLeadTone(loaded, 1);
    assert.equal(canvas.callsTo('stroke')[0].strokeStyle, 'rgba(255,255,255,1)');

    const heightAtBounce = Number(canvas.callsTo('arc')[0].args[1]);
    page.tick(1010);
    assert.equal(canvas.callsTo('stroke').at(-CIRCLES)?.strokeStyle, baseColor);
    assert.ok(Number(canvas.callsTo('arc').at(-CIRCLES)?.args[1]) < heightAtBounce, 'it travels back up');
  });

  test('bounces off the top and heads down again', async (t) => {
    const loaded = await loadPolyrhythm(t);
    const { page } = loaded;
    const canvas = page.context();
    page.query('#play').click();
    runUntilLeadTone(loaded, 2);
    const heightAtBounce = Number(canvas.callsTo('arc')[0].args[1]);
    assert.ok(heightAtBounce >= 22.5 && heightAtBounce < 24, 'touching the top edge');
    page.tick(100);
    assert.ok(Number(canvas.callsTo('arc').at(-CIRCLES)?.args[1]) > heightAtBounce);
  });

  test('enables pause and reset only once the simulation has started', async (t) => {
    const { page } = await loadPolyrhythm(t);
    const pause = page.query<HTMLButtonElement>('#pause-button');
    const reset = page.query<HTMLButtonElement>('#reset-button');
    assert.ok(pause.disabled && reset.disabled);

    page.query('#play').click();
    assert.ok(!pause.disabled && !reset.disabled);
  });

  test('pause freezes every circle and play carries on from the same place', async (t) => {
    const { page } = await loadPolyrhythm(t);
    const pause = page.query('#pause-button');
    page.query('#play').click();
    page.tick(500);
    const before = latestHeights(page);
    const { calls } = page.context();

    pause.click();
    assert.equal(pause.textContent, 'Play');
    calls.length = 0;
    page.tick(1000);
    assert.equal(calls.length, 0, 'nothing is drawn while paused');

    pause.click();
    assert.equal(pause.textContent, 'Pause');
    const after = latestHeights(page);
    const steps = after.map((height, index) => height - before[index]);
    assert.ok(steps.every((step) => step > 0 && step < 1), 'each circle moves a single step on');
  });

  test('pausing and playing repeatedly never runs two loops at once', async (t) => {
    const { page } = await loadPolyrhythm(t);
    const pause = page.query('#pause-button');
    page.query('#play').click();
    for (let press = 0; press < 6; press += 1) pause.click();
    const canvas = page.context();
    canvas.calls.length = 0;
    page.tick(STEP_MS);
    assert.equal(canvas.callsTo('clearRect').length, 1);
  });

  test('play wakes audio that was suspended while paused', async (t) => {
    const { page, audio } = await loadPolyrhythm(t);
    const pause = page.query('#pause-button');
    page.query('#play').click();
    pause.click();
    const resume = t.mock.fn(() => Promise.reject(new Error('a phone call holds the audio')));
    Object.assign(audio[0], { state: 'suspended', resume });
    pause.click();
    await page.flush();
    assert.equal(resume.mock.callCount(), 1);
  });

  test('reset while running restarts from the top and keeps going', async (t) => {
    const { page } = await loadPolyrhythm(t);
    page.query('#play').click();
    const firstFrame = latestHeights(page);
    page.tick(500);
    assert.notDeepEqual(latestHeights(page), firstFrame);

    page.query('#reset-button').click();
    page.tick(STEP_MS);
    assert.deepEqual(latestHeights(page), firstFrame);
    page.tick(STEP_MS);
    assert.ok(latestHeights(page).every((height, index) => height > firstFrame[index]));
  });

  test('reset while paused redraws the circles at the top and stays paused', async (t) => {
    const loaded = await loadPolyrhythm(t);
    const { page } = loaded;
    const canvas = page.context();
    page.query('#play').click();
    const baseColor = canvas.callsTo('stroke')[0].strokeStyle;
    runUntilLeadTone(loaded, 1);
    page.query('#pause-button').click();
    canvas.calls.length = 0;

    page.query('#reset-button').click();
    assert.deepEqual(latestHeights(page), Array(CIRCLES).fill(22.5), 'touching the top edge');
    assert.equal(canvas.callsTo('stroke')[0].strokeStyle, baseColor, 'the bounce flash is cleared');
    page.tick(1000);
    assert.equal(canvas.callsTo('clearRect').length, 1);
    assert.equal(page.query('#pause-button').textContent, 'Play');
  });

  test('reset keeps the chosen speed and pitch', async (t) => {
    const loaded = await loadPolyrhythm(t);
    const { page, audio } = loaded;
    page.setValue('#speed', '2');
    page.setValue('#pitch', '-12');
    page.query('#play').click();
    const firstFrame = latestHeights(page);
    page.query('#reset-button').click();
    page.tick(STEP_MS);

    assert.deepEqual(latestHeights(page), firstFrame);
    assert.equal(page.query<HTMLInputElement>('#speed').value, '2');
    for (let step = 0; step < 4000 && audio[0].oscillators.length === 0; step += 1) page.tick(STEP_MS);
    assert.equal(audio[0].oscillators[0].frequency.value, LEAD_TONE / 2);
  });

  test('unlocks suspended audio during the press, as iOS requires', async (t) => {
    const { page, audio } = await loadPolyrhythm(t, 'AudioContext', 'suspended');
    page.query('#play').click();
    const [context] = audio;

    assert.equal(context.resumes, 1);
    assert.equal(context.state, 'running');
    const [silence] = context.bufferSources;
    assert.ok(silence.started);
    assert.deepEqual(silence.outputs, [context.destination]);
  });

  test('skips tones while audio is interrupted and resumes for the next one', async (t) => {
    const loaded = await loadPolyrhythm(t);
    const { page, audio } = loaded;
    page.query('#play').click();
    const [context] = audio;
    runUntilLeadTone(loaded, 1);
    const tonesBefore = context.oscillators.length;
    context.state = 'interrupted';
    context.resumeError = new Error('a phone call holds the audio');
    for (let step = 0; step < 400; step += 1) page.tick(STEP_MS);
    await page.flush();

    assert.ok(context.resumes > 0, 'keeps asking for audio back');
    assert.equal(context.oscillators.length, tonesBefore, 'queues nothing to burst out later');

    context.resumeError = null;
    runUntilLeadTone(loaded, 2);
    assert.equal(context.state, 'running');
  });

  test('falls back to the prefixed audio context', async (t) => {
    const { page, audio } = await loadPolyrhythm(t, 'webkitAudioContext');
    page.query('#play').click();
    assert.equal(audio.length, 1);
    assert.equal(page.context().callsTo('arc').length, CIRCLES);
  });

  test('keeps the play button and draws nothing without Web Audio', async (t) => {
    const { page } = await loadPolyrhythm(t, 'unsupportedAudioContext');
    page.query('#play').click();
    assert.equal(page.query('#play').style.display, '');
    assert.equal(page.query<HTMLButtonElement>('#pause-button').disabled, true);
    assert.equal(page.context().calls.length, 0);
  });

  test('leaves the page alone when the canvas has no 2D context', async (t) => {
    const page = await loadPage(t, {
      body: '<link href="a.css"><canvas id="canvas"></canvas><button id="play"></button>'
        + '<button id="pause-button"></button><button id="reset-button"></button>',
      script: 'posts/polyrhythm.ts',
      setup: (window) => {
        installWebAudio(window);
        Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
      },
    });
    page.fire(page.query('link'), 'load');
    page.query('#play').click();
    assert.equal(page.query('#play').style.display, '');
    assert.equal(page.query<HTMLCanvasElement>('canvas').width, 300, 'keeps the default size');
  });
});
