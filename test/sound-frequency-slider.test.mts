import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import type { DOMWindow } from 'jsdom';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';
import { installWebAudio } from './helpers/web-audio.mts';
import type { RecordingAudioContext } from './helpers/web-audio.mts';

interface SoundInstance {
  isPlaying: () => boolean;
  start: () => void;
  stop: () => void;
  setFrequency: (frequency: number) => void;
}

interface Tones {
  numberOfScales: number;
  order: string[];
  hertz: Record<string, number>;
  labels: Record<string, string>;
}

/**
 * Runs the page's own inline script that defines the slider template.
 */
function defineTemplate(window: DOMWindow): void {
  const script = [...window.document.querySelectorAll('script')]
    .find((element) => element.textContent?.includes('window.soundSlider'));
  assert.ok(script?.textContent, 'the page defines a slider template');
  vm.runInNewContext(script.textContent, { window });
}

/**
 * Loads the slider page with a recording audio context.
 */
async function loadSliders(t: TestContext): Promise<{ page: BrowserPage; audio: RecordingAudioContext[] }> {
  let audio: RecordingAudioContext[] = [];
  const page = await loadPage(t, {
    goldenPath: '/posts/sound-frequency-slider/',
    script: 'posts/sound-frequency-slider/index.ts',
    setup: (window) => {
      audio = installWebAudio(window);
      defineTemplate(window);
    },
  });
  return { page, audio };
}

/**
 * Loads the sound module and builds one sound.
 */
async function createSound(
  t: TestContext,
  audioName = 'AudioContext',
): Promise<{ page: BrowserPage; sound: SoundInstance; context: RecordingAudioContext }> {
  let audio: RecordingAudioContext[] = [];
  const page = await loadPage(t, {
    script: '_modules/sound.ts',
    setup: (window) => {
      audio = installWebAudio(window, audioName);
    },
  });
  const Sound = page.exports as new () => SoundInstance;
  const sound = new Sound();
  return { page, sound, context: audio[0] };
}

/**
 * Returns the frequency an audio context's oscillator was last set to.
 */
function currentFrequency(context: RecordingAudioContext): number | undefined {
  return context.oscillators[0].frequency.scheduled.at(-1)?.value;
}

/**
 * Lets the slider's 100ms polling loops run. One long tick would run each loop only once.
 */
function poll(page: BrowserPage): void {
  for (let step = 0; step < 6; step += 1) page.tick(50);
}

describe('sound', () => {
  test('starts silent and disconnected from the speakers', async (t) => {
    const { sound, context } = await createSound(t);
    assert.equal(sound.isPlaying(), false);
    assert.equal(context.oscillators[0].type, 'sine');
    assert.notEqual(context.oscillators[0].startedAt, null);
    assert.equal(currentFrequency(context), 261.6);
    assert.deepEqual(context.oscillators[0].outputs, [context.gains[0]]);
    assert.deepEqual(context.gains[0].outputs, []);
  });

  test('start connects the speakers and fades in once', async (t) => {
    const { page, sound, context } = await createSound(t);
    sound.start();
    sound.start();
    await page.flush();
    const [gain] = context.gains;

    assert.equal(sound.isPlaying(), true);
    assert.deepEqual(gain.outputs, [context.destination]);
    assert.deepEqual(gain.gain.scheduled, [
      { method: 'exponentialRampToValueAtTime', value: 1, time: context.currentTime + 0.04 }
    ]);
  });

  test('stop fades out before disconnecting the speakers', async (t) => {
    const { page, sound, context } = await createSound(t);
    sound.start();
    await page.flush();
    const [gain] = context.gains;
    sound.stop();

    assert.equal(gain.gain.scheduled.at(-1)?.value, 0.00001);
    page.tick(199);
    assert.deepEqual(gain.outputs, [context.destination], 'still fading');
    page.tick(1);
    assert.deepEqual(gain.outputs, []);
    assert.equal(sound.isPlaying(), false);
  });

  test('stopping a sound that never started leaves it stopped', async (t) => {
    const { page, sound, context } = await createSound(t);
    sound.stop();
    page.tick(200);
    assert.equal(sound.isPlaying(), false);
    assert.deepEqual(context.gains[0].outputs, []);
  });

  test('uses the prefixed audio context when it is the only one', async (t) => {
    const { sound, context } = await createSound(t, 'webkitAudioContext');
    sound.setFrequency(440);
    assert.equal(currentFrequency(context), 440);
  });

  test('explains that the browser lacks Web Audio', async (t) => {
    await assert.rejects(createSound(t, 'unsupportedAudioContext'), /Web Audio API is not supported/);
  });
});

describe('tones', () => {
  test('every note is tuned to equal temperament around A4 = 440 Hz', async (t) => {
    const { exports } = await loadPage(t, { script: '_modules/tones.ts' });
    const { hertz, labels, numberOfScales, order } = exports as Tones;
    // `order` starts at A, but octave numbers change at C.
    const fromC = [...order.slice(3), ...order.slice(0, 3)];

    assert.equal(Object.keys(hertz).length, numberOfScales * order.length);
    for (let octave = 0; octave < numberOfScales; octave += 1) {
      fromC.forEach((note, semitone) => {
        const semitonesFromA4 = (octave - 4) * 12 + semitone - 9;
        const expected = 440 * 2 ** (semitonesFromA4 / 12);
        const actual = hertz[`${note}${octave}`];
        assert.ok(Math.abs(actual / expected - 1) < 0.001, `${note}${octave} is ${actual}, expected ${expected}`);
      });
    }
    assert.deepEqual(Object.keys(labels).sort(), [...order].sort());
  });
});

describe('sound frequency slider', () => {
  test('opens with one slider set to middle C', async (t) => {
    const { page, audio } = await loadSliders(t);
    page.tick(100);

    assert.equal(page.document.querySelectorAll('.sound-slider').length, 1);
    assert.equal(page.query<HTMLInputElement>('.hertz-input').value, '261.6');
    assert.equal(page.query<HTMLInputElement>('.hertz-slider').value, '261.6');
    assert.equal(page.query<HTMLSelectElement>('.sound-slider select').value, '261.6');
    assert.equal(currentFrequency(audio[0]), 261.6);
  });

  test('lists every tone from highest to lowest with aligned labels', async (t) => {
    const { page } = await loadSliders(t);
    const options = [...page.query<HTMLSelectElement>('.sound-slider select').options];
    const values = options.map((option) => Number(option.value));

    assert.equal(options.length, 108);
    assert.deepEqual(values, [...values].sort((a, b) => b - a));
    assert.equal(options[0].text, '8 B ----- 7902');
    assert.equal(options.at(-1)?.text, '0 C ------- 16.35');
  });

  test('picking a tone or typing a frequency retunes the sound and syncs the controls', async (t) => {
    const { page, audio } = await loadSliders(t);
    page.setValue('.sound-slider select', '440');
    page.tick(100);
    assert.equal(currentFrequency(audio[0]), 440);
    assert.equal(page.query<HTMLInputElement>('.hertz-input').value, '440');
    assert.equal(page.query<HTMLInputElement>('.hertz-slider').value, '440');

    page.setValue('.hertz-input', '1000.5');
    page.tick(100);
    assert.equal(currentFrequency(audio[0]), 1000.5);
    assert.equal(page.query<HTMLInputElement>('.hertz-slider').value, '1000.5');
  });

  test('follows the slider only while the mouse button is held', async (t) => {
    const { page, audio } = await loadSliders(t);
    const slider = page.query<HTMLInputElement>('.hertz-slider');
    // Pressing between two updates keeps the sampling and updating loops out of step.
    page.tick(50);
    page.fire(slider, 'mousedown');
    page.tick(50);
    slider.value = '500';
    poll(page);
    assert.equal(currentFrequency(audio[0]), 500);

    page.fire(page.document.documentElement, 'mouseup');
    poll(page);
    slider.value = '900';
    poll(page);
    assert.equal(currentFrequency(audio[0]), 500);
  });

  // The controls update every 100ms. A quick drag can end before the next update or straddle it.
  const quickDrags: Array<[string, number]> = [['between two updates', 50], ['across an update', 95]];
  quickDrags.forEach(([name, wait]) => {
    test(`a quick drag ${name} keeps the released value`, async (t) => {
      const { page, audio } = await loadSliders(t);
      const slider = page.query<HTMLInputElement>('.hertz-slider');
      poll(page);
      page.tick(wait);
      page.fire(slider, 'mousedown');
      page.tick(2);
      slider.value = '500';
      page.fire(slider, 'input');
      page.tick(6);
      page.fire(slider, 'mouseup');
      poll(page);

      assert.equal(slider.value, '500');
      assert.equal(page.query<HTMLInputElement>('.hertz-input').value, '500');
      assert.equal(currentFrequency(audio[0]), 500);
    });
  });

  test('the play button toggles its icon and the sound', async (t) => {
    const { page, audio } = await loadSliders(t);
    const button = page.query('.play-pause');
    const [{ destination, gains: [gain] }] = audio;

    button.click();
    await page.flush();
    assert.ok(button.classList.contains('pause') && !button.classList.contains('play'));
    assert.deepEqual(gain.outputs, [destination]);

    button.click();
    page.tick(200);
    assert.ok(button.classList.contains('play') && !button.classList.contains('pause'));
    assert.deepEqual(gain.outputs, []);
  });

  test('adds independent sliders and removes only the one asked for', async (t) => {
    const { page, audio } = await loadSliders(t);
    page.query('button[value=add]').click();
    const [first, second] = page.document.querySelectorAll<HTMLElement>('.sound-slider');
    assert.equal(audio.length, 2);

    const input = second.querySelector<HTMLInputElement>('.hertz-input');
    const remove = first.querySelector<HTMLButtonElement>('button[value=remove]');
    assert.ok(input && remove);
    input.value = '880';
    page.fire(input, 'change');
    page.tick(100);
    assert.equal(currentFrequency(audio[1]), 880);
    assert.equal(currentFrequency(audio[0]), 261.6);

    remove.click();
    assert.equal(first.style.display, 'none');
    page.tick(250);
    assert.deepEqual([...page.document.querySelectorAll('.sound-slider')], [second]);
  });

  test('does nothing on a page without a slider holder', async (t) => {
    let audio: RecordingAudioContext[] = [];
    await loadPage(t, {
      body: '<main></main>',
      script: 'posts/sound-frequency-slider/index.ts',
      setup: (window) => {
        audio = installWebAudio(window);
      },
    });
    assert.equal(audio.length, 0);
  });
});
