import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';
import { installWebAudio } from './helpers/web-audio.mts';
import type { RecordingAudioContext } from './helpers/web-audio.mts';

interface PadPage {
  page: BrowserPage;
  context: RecordingAudioContext;
  pad: HTMLElement;
}

/** Loads the sound pad with a recording audio context and a 200 x 100 pad at (10, 20). */
async function loadPad(t: TestContext): Promise<PadPage> {
  let audio: RecordingAudioContext[] = [];
  const page = await loadPage(t, {
    goldenPath: '/posts/sound-pad/',
    script: 'posts/sound-pad.ts',
    setup: (window) => { audio = installWebAudio(window); },
  });
  const pad = document.querySelector<HTMLElement>('pad-component');
  assert.ok(pad);
  pad.getBoundingClientRect = () => ({ left: 10, top: 20, width: 200, height: 100 }) as DOMRect;
  assert.equal(audio.length, 1);
  return { page, context: audio[0], pad };
}

/** Dispatches a mouse event at a viewport position. */
function mouse(target: EventTarget, type: string, clientX = 0, clientY = 0): void {
  target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX, clientY }));
}

describe('sound pad', () => {
  test('starts as a middle C sine wave', async (t) => {
    const { context } = await loadPad(t);
    assert.equal(context.oscillators[0].type, 'sine');
    assert.equal(context.oscillators[0].frequency.scheduled.at(-1)?.value, 261.6);
  });

  test('maps the pointer position to pitch and volume', async (t) => {
    const { context } = await loadPad(t);
    mouse(document, 'mousemove', 110, 70);
    assert.equal(context.oscillators[0].frequency.scheduled.at(-1)?.value, 547.5);
    assert.equal(context.gains[0].gain.scheduled.at(-1)?.value, 1.05);
    assert.equal(document.getElementById('frequency')?.textContent, '547.5');
    assert.equal(document.getElementById('volume')?.textContent, '1.05');
  });

  test('ignores pointer positions on and past the far edges', async (t) => {
    const { context } = await loadPad(t);
    const before = context.oscillators[0].frequency.scheduled.length;
    [[9, 70], [210, 70], [110, 19], [110, 120]].forEach(([x, y]) => mouse(document, 'mousemove', x, y));
    assert.equal(context.oscillators[0].frequency.scheduled.length, before);
    assert.equal(document.getElementById('frequency')?.textContent, '');
  });

  test('plays while pressed, stops on leaving and resumes on re-entry', async (t) => {
    const { page, context, pad } = await loadPad(t);
    const [gain] = context.gains;
    /** Reports whether the pad is audible once pending timers have run. */
    const isConnected = async (): Promise<boolean> => {
      await Promise.resolve();
      page.tick(200);
      return gain.outputs.includes(context.destination);
    };
    mouse(pad, 'mouseenter');
    assert.equal(await isConnected(), false, 'hovering alone is silent');
    mouse(pad, 'mousedown');
    assert.equal(await isConnected(), true);
    mouse(pad, 'mouseleave');
    assert.equal(await isConnected(), false);
    mouse(pad, 'mouseenter');
    assert.equal(await isConnected(), true);
    mouse(document, 'mouseup');
    assert.equal(await isConnected(), false);
  });

  test('switches waveform from the select', async (t) => {
    const { context } = await loadPad(t);
    const select = document.querySelector<HTMLSelectElement>('sound-pad select');
    assert.ok(select);
    select.value = 'square';
    select.dispatchEvent(new window.Event('change'));
    assert.equal(context.oscillators[0].type, 'square');
  });
});
