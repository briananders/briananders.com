import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);

interface PlaybackState {
  speed: number;
  pitch: number;
}

interface PlaybackControlsModule {
  CONTROL_IDS: Record<'speed' | 'speedValue' | 'pitch' | 'pitchValue', string>;
  bindPlaybackControls: (options: {
    onSpeedChange: (speed: number) => void;
    onPitchChange: (semitones: number) => void;
    root?: ParentNode;
  }) => PlaybackState | null;
  describePitch: (semitones: number) => string;
  formatPitch: (semitones: number) => string;
  formatSpeed: (speed: number) => string;
  semitoneRatio: (semitones: number) => number;
  transpose: (frequency: number, semitones: number) => number;
}

const controls: PlaybackControlsModule = require('../src/ts/_modules/playback-controls.ts');

const goldenDir = path.join(process.cwd(), 'golden');
const PAGES = {
  polyrhythm: { slug: 'polyrhythm', script: '../src/ts/posts/polyrhythm.ts', start: 'play', speed: 1 },
  pendulum: { slug: 'pendulum-wave', script: '../src/ts/posts/pendulum-wave.ts', start: 'start-button', speed: 0.2 },
};
type PageName = keyof typeof PAGES;

// Both simulations are designed around this rate: polyrhythm schedules a
// frame every 1000 / 240 ms and pendulum-wave reads requestAnimationFrame time.
const FRAME_MS = 1000 / 240;

interface Point {
  x: number;
  y: number;
}

interface Tone {
  frame: number;
  frequency: number;
}

interface PageHarness {
  document: Document;
  /** Clicks the page's Start button, which also runs the first frame for polyrhythm. */
  start: () => void;
  /** Runs the next `count` scheduled animation frames. */
  step: (count: number) => void;
  /** Moves a slider the way a user does: set the value, then fire `input`. */
  setRange: (id: string, value: number) => void;
  /** Ball or bob centres drawn in the latest frame, left to right. */
  positions: () => Point[];
  /** Every oscillator started, in order, with the frame it started on. */
  tones: Tone[];
}

/**
 * A 2D canvas context that records only what the tests read: a frame starts
 * at `clearRect`, and each `arc` is a ball or bob centre. Every other method
 * is a no-op.
 */
function recordingContext(frame: { count: number; arcs: Point[] }): object {
  const handlers: Record<string, (...args: number[]) => void> = {
    clearRect: () => {
      frame.count++;
      frame.arcs = [];
    },
    arc: (x, y) => {
      frame.arcs.push({ x, y });
    },
  };
  return new Proxy({}, {
    get: (_target, key) => handlers[String(key)] || (() => {}),
    set: () => true,
  });
}

/**
 * The subset of the Web Audio API the two pages use. Oscillators report their
 * frequency when they start, which is when the page has finished setting it.
 */
function fakeAudioContext(tones: Tone[], currentFrame: () => number): unknown {
  /** An AudioParam whose automation calls are no-ops. */
  const param = () => ({
    value: 0,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
  });
  /** An AudioNode with optional extra fields. */
  const node = (extra: object = {}) => ({
    connect: () => {},
    disconnect: () => {},
    start: () => {},
    stop: () => {},
    ...extra,
  });

  return class FakeAudioContext {
    currentTime = 0;

    // Small, so pendulum-wave's 8-second reverb impulse stays cheap to fill.
    sampleRate = 100;

    state = 'running';

    destination = node();

    createOscillator() {
      const frequency = param();
      return node({
        frequency,
        start: () => tones.push({ frame: currentFrame(), frequency: frequency.value }),
      });
    }

    createGain() { return node({ gain: param() }); }

    createStereoPanner() { return node({ pan: param() }); }

    createConvolver() { return node(); }

    createBufferSource() { return node(); }

    createDynamicsCompressor() {
      return node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
    }

    createBuffer(channels: number, length: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (channel: number) => data[channel] };
    }

    resume() { return Promise.resolve(); }
  };
}

/**
 * Returns a loader for real page scripts running against their real rendered
 * markup (golden/), with canvas, audio and the animation clock faked so every
 * frame is deterministic.
 */
function pageLoader(t: TestContext) {
  // document-ready waits on setTimeout, and polyrhythm schedules each
  // oscillator's stop with it. Mocking keeps both instant and off the real clock.
  t.mock.timers.enable({ apis: ['setTimeout'] });

  return function loadPage(name: PageName, beforeInit?: (document: Document) => void): PageHarness {
    const page = PAGES[name];
    const html = readFileSync(path.join(goldenDir, 'posts', page.slug, 'index.html'), 'utf8');
    const dom = new JSDOM(html, { url: `http://localhost/posts/${page.slug}/` });
    const { window } = dom;
    const frame = { count: 0, arcs: [] as Point[] };
    const tones: Tone[] = [];
    const queue: Array<(timestamp: number) => void> = [];
    let clock = 0;

    /** Queues a frame callback; the test runs it with `step()`. */
    const schedule = (callback: (timestamp: number) => void) => queue.push(callback);
    Object.assign(window, {
      AudioContext: fakeAudioContext(tones, () => frame.count),
      // Polyrhythm animates with window.setTimeout, pendulum-wave with rAF.
      setTimeout: schedule,
      requestAnimationFrame: schedule,
      cancelAnimationFrame: () => { queue.length = 0; },
    });
    const context = recordingContext(frame);
    Object.assign(window.HTMLCanvasElement.prototype, { getContext: () => context });

    beforeInit?.(window.document);

    Object.assign(globalThis, { window, document: window.document });
    delete require.cache[require.resolve(page.script)];
    require(page.script);

    // polyrhythm waits for its stylesheets as well as the DOM. document-ready only
    // counts a load once the sheet is attached, which jsdom never does here.
    window.document.querySelectorAll('link[href*=".css"]').forEach((link) => {
      Object.defineProperty(link, 'sheet', { configurable: true, value: {} });
      link.dispatchEvent(new window.Event('load'));
    });
    t.mock.timers.tick(1);

    return {
      document: window.document,
      start: () => {
        const button = window.document.getElementById(page.start);
        assert.ok(button, `#${page.start} should exist`);
        button.click();
      },
      step: (count) => {
        for (let i = 0; i < count; i++) {
          const callback = queue.shift();
          assert.ok(callback, 'the animation loop should keep scheduling frames');
          clock += FRAME_MS;
          callback(clock);
        }
      },
      setRange: (id, value) => {
        const input = window.document.getElementById(id) as HTMLInputElement | null;
        assert.ok(input, `#${id} should exist`);
        input.value = String(value);
        input.dispatchEvent(new window.Event('input'));
      },
      positions: () => [...frame.arcs].sort((a, b) => a.x - b.x),
      tones,
    };
  };
}

/**
 * Asserts two frames show every element at the same place.
 */
function assertSamePositions(actual: Point[], expected: Point[]): void {
  assert.equal(actual.length, expected.length, 'same number of elements drawn');
  expected.forEach((point, i) => {
    assert.ok(
      Math.abs(actual[i].x - point.x) < 1e-6 && Math.abs(actual[i].y - point.y) < 1e-6,
      `element ${i} at (${actual[i].x}, ${actual[i].y}), expected (${point.x}, ${point.y})`,
    );
  });
}

/**
 * Asserts one frequency is another transposed by `semitones`.
 */
function assertTransposed(actual: number, original: number, semitones: number): void {
  const expected = original * 2 ** (semitones / 12);
  assert.ok(Math.abs(actual - expected) < 1e-9 * expected, `${actual} Hz should be ${expected} Hz`);
}

/**
 * Mean frames between consecutive notes, per element. Each element plays its
 * own frequency, so ascending frequency order identifies it.
 */
function meanIntervals(tones: Tone[]): number[] {
  const byFrequency = new Map<number, number[]>();
  tones.forEach(({ frame, frequency }) => {
    byFrequency.set(frequency, [...(byFrequency.get(frequency) || []), frame]);
  });
  return [...byFrequency.keys()].sort((a, b) => a - b).map((frequency) => {
    const frames = byFrequency.get(frequency) || [];
    assert.ok(frames.length >= 3, `${frequency} Hz should sound at least 3 times to measure its interval`);
    return (frames[frames.length - 1] - frames[0]) / (frames.length - 1);
  });
}

/**
 * Asserts that at `speed`, every element's interval is the reference interval
 * divided by the speed, which also keeps every element-to-element ratio.
 */
function assertIntervalsScaled(scaled: number[], reference: number[], speed: number): void {
  assert.equal(scaled.length, reference.length, 'every element should sound at both speeds');
  reference.forEach((interval, i) => {
    const expected = interval / speed;
    // Notes land on whole frames, so allow 1% for rounding to the frame grid.
    assert.ok(
      Math.abs(scaled[i] - expected) < expected * 0.01,
      `element ${i}: ${scaled[i]} frames between notes at ${speed}x, expected ${expected}`,
    );
    const ratio = scaled[i] / scaled[0];
    const referenceRatio = interval / reference[0];
    assert.ok(
      Math.abs(ratio - referenceRatio) < referenceRatio * 0.01,
      `element ${i} to element 0 interval ratio is ${ratio} at ${speed}x, expected ${referenceRatio}`,
    );
  });
}

/**
 * Pendulum-wave starts two oscillators per note, the fundamental then a
 * shimmer an octave up. Returns the fundamentals, after checking the pairing.
 */
function fundamentals(tones: Tone[]): Tone[] {
  assert.equal(tones.length % 2, 0, 'every note should start two oscillators');
  const notes = tones.filter((_tone, i) => i % 2 === 0);
  notes.forEach((note, i) => {
    assert.equal(tones[(2 * i) + 1].frequency, note.frequency * 2, 'the shimmer partial sits an octave up');
  });
  return notes;
}

describe('playback-controls module', () => {
  test('semitoneRatio follows equal temperament', () => {
    assert.equal(controls.semitoneRatio(0), 1);
    assert.equal(controls.semitoneRatio(-12), 0.5);
    assert.equal(controls.semitoneRatio(-24), 0.25);
    assert.equal(controls.semitoneRatio(12), 2);
    assert.ok(Math.abs(controls.semitoneRatio(7) - 1.4983070768766815) < 1e-12, 'a fifth up');
    assert.ok(controls.semitoneRatio(-1) < 1 && controls.semitoneRatio(1) > 1, 'sign sets direction');
  });

  test('transpose keeps the interval between any two notes', () => {
    const scale = [65.40639, 82.40689, 97.99886, 110, 130.8128]; // C2 E2 G2 A2 C3
    [-24, -13, -5, 0, 3, 12].forEach((semitones) => {
      const moved = scale.map((frequency) => controls.transpose(frequency, semitones));
      for (let i = 1; i < scale.length; i++) {
        const original = scale[i] / scale[i - 1];
        assert.ok(Math.abs((moved[i] / moved[i - 1]) - original) < 1e-12, `interval ${i} at ${semitones} st`);
      }
      assertTransposed(moved[0], scale[0], semitones);
    });
  });

  test('formatSpeed trims float noise from the slider step', () => {
    assert.equal(controls.formatSpeed(1), '1x');
    assert.equal(controls.formatSpeed(0.2), '0.2x');
    assert.equal(controls.formatSpeed(0.05), '0.05x');
    assert.equal(controls.formatSpeed(0.15000000000000002), '0.15x');
    assert.equal(controls.formatSpeed(2), '2x');
  });

  test('formatPitch signs every non-zero transposition', () => {
    assert.equal(controls.formatPitch(0), '0 st');
    assert.equal(controls.formatPitch(-12), '−12 st');
    assert.equal(controls.formatPitch(-1), '−1 st');
    assert.equal(controls.formatPitch(5), '+5 st');
  });

  test('describePitch reads as words, singular for one step', () => {
    assert.equal(controls.describePitch(0), 'Original pitch');
    assert.equal(controls.describePitch(-1), '1 semitone down');
    assert.equal(controls.describePitch(-24), '24 semitones down');
    assert.equal(controls.describePitch(7), '7 semitones up');
  });

  describe('bindPlaybackControls', () => {
    /**
     * Builds the partial's markup with the given starting slider values.
     */
    function controlsDom(speed: string, pitch: string): JSDOM {
      const dom = new JSDOM(`<!DOCTYPE html><body>
        <output id="speed-value">1x</output>
        <input id="speed" type="range" min="0.25" max="2" step="0.05" value="1">
        <output id="pitch-value">0 st</output>
        <input id="pitch" type="range" min="-24" max="12" step="1" value="0">
      </body>`);
      const doc = dom.window.document;
      // Setting .value after parse is what a browser's form restore does.
      (doc.getElementById('speed') as HTMLInputElement).value = speed;
      (doc.getElementById('pitch') as HTMLInputElement).value = pitch;
      return dom;
    }

    test('returns null and binds nothing when the page has no controls', () => {
      const dom = new JSDOM('<!DOCTYPE html><body></body>');
      const state = controls.bindPlaybackControls({
        onSpeedChange: () => assert.fail('no speed control to report'),
        onPitchChange: () => assert.fail('no pitch control to report'),
        root: dom.window.document,
      });
      assert.equal(state, null);
    });

    test('reports and shows restored slider values on bind, not just the defaults', () => {
      const { document: doc } = controlsDom('0.5', '-12').window;
      const reported: Array<[string, number]> = [];
      const state = controls.bindPlaybackControls({
        onSpeedChange: (speed) => reported.push(['speed', speed]),
        onPitchChange: (pitch) => reported.push(['pitch', pitch]),
        root: doc,
      });

      assert.deepEqual(state, { speed: 0.5, pitch: -12 });
      assert.deepEqual(reported, [['speed', 0.5], ['pitch', -12]]);
      assert.equal(doc.getElementById('speed-value')?.textContent, '0.5x');
      assert.equal(doc.getElementById('pitch-value')?.textContent, '−12 st');
      assert.equal(doc.getElementById('pitch')?.getAttribute('aria-valuetext'), '12 semitones down');
    });

    test('reports each slider move as a number and updates its output', () => {
      const dom = controlsDom('1', '0');
      const doc = dom.window.document;
      const speeds: number[] = [];
      const pitches: number[] = [];
      controls.bindPlaybackControls({
        onSpeedChange: (speed) => speeds.push(speed),
        onPitchChange: (pitch) => pitches.push(pitch),
        root: doc,
      });

      const speed = doc.getElementById('speed') as HTMLInputElement;
      speed.value = '1.75';
      speed.dispatchEvent(new dom.window.Event('input'));
      const pitch = doc.getElementById('pitch') as HTMLInputElement;
      pitch.value = '5';
      pitch.dispatchEvent(new dom.window.Event('input'));

      assert.deepEqual(speeds, [1, 1.75]);
      assert.deepEqual(pitches, [0, 5]);
      assert.equal(doc.getElementById('speed-value')?.textContent, '1.75x');
      assert.equal(doc.getElementById('pitch-value')?.textContent, '+5 st');
      assert.equal(pitch.getAttribute('aria-valuetext'), '5 semitones up');
    });
  });
});

describe('rendered speed and pitch controls', () => {
  (Object.keys(PAGES) as PageName[]).forEach((name) => {
    const page = PAGES[name];
    const html = readFileSync(path.join(goldenDir, 'posts', page.slug, 'index.html'), 'utf8');
    const doc = new JSDOM(html).window.document;

    test(`/posts/${page.slug}/ renders every control the script binds`, () => {
      Object.values(controls.CONTROL_IDS).forEach((id) => {
        assert.ok(doc.getElementById(id), `#${id} should be rendered`);
      });
    });

    test(`/posts/${page.slug}/ pitch reaches further down than up, in whole semitones`, () => {
      const pitch = doc.getElementById(controls.CONTROL_IDS.pitch) as HTMLInputElement;
      const min = Number(pitch.min);
      const max = Number(pitch.max);
      assert.equal(pitch.value, '0', 'starts at the original pitch');
      assert.equal(pitch.step, '1', 'whole semitones keep the scale in tune');
      assert.ok(min < 0 && max > 0, 'goes both ways');
      assert.ok(Math.abs(min) > max, `down range (${min}) should exceed up range (${max})`);
    });

    test(`/posts/${page.slug}/ speed starts at ${page.speed}x inside its range`, () => {
      const speed = doc.getElementById(controls.CONTROL_IDS.speed) as HTMLInputElement;
      assert.equal(Number(speed.value), page.speed);
      assert.ok(Number(speed.min) > 0, 'speed never reaches zero or reverses');
      assert.ok(Number(speed.min) < page.speed && page.speed < Number(speed.max), 'can go slower and faster');
    });
  });
});

describe('/posts/polyrhythm/ simulation', () => {
  test('at 2x, every ball reaches in half the frames exactly where it is at 1x', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('polyrhythm');
    reference.start();
    reference.step(4799);

    const doubled = loadPage('polyrhythm');
    doubled.setRange('speed', 2);
    doubled.start();
    doubled.step(2399);

    assert.ok(reference.tones.length > 40, 'the run should span many bounces');
    assertSamePositions(doubled.positions(), reference.positions());
  });

  test('changing speed mid-flight keeps every ball in phase', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('polyrhythm');
    reference.start();
    reference.step(2999);

    // 1000 frames at 1x + 2000 at 0.5x + 500 at 2x = 3000 frames' worth at 1x.
    const varied = loadPage('polyrhythm');
    varied.start();
    varied.step(999);
    varied.setRange('speed', 0.5);
    varied.step(2000);
    varied.setRange('speed', 2);
    varied.step(500);

    assertSamePositions(varied.positions(), reference.positions());
  });

  test('every bounce interval scales by 1/speed and keeps its ratio to the others', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('polyrhythm');
    reference.start();
    reference.step(6000);
    const referenceIntervals = meanIntervals(reference.tones);
    assert.equal(referenceIntervals.length, 20, 'all 20 balls should bounce');

    [0.25, 0.5, 2].forEach((speed) => {
      const page = loadPage('polyrhythm');
      page.setRange('speed', speed);
      page.start();
      page.step(Math.round(6000 / speed));
      assertIntervalsScaled(meanIntervals(page.tones), referenceIntervals, speed);
    });
  });

  test('pitch transposes every note by the same interval and leaves the timing alone', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('polyrhythm');
    reference.start();
    reference.step(3000);

    [-24, -7, 12].forEach((semitones) => {
      const page = loadPage('polyrhythm');
      page.setRange('pitch', semitones);
      page.start();
      page.step(3000);

      assert.equal(page.tones.length, reference.tones.length, `${semitones} st: same number of notes`);
      page.tones.forEach((tone, i) => {
        assert.equal(tone.frame, reference.tones[i].frame, `${semitones} st: note ${i} on the same frame`);
        assertTransposed(tone.frequency, reference.tones[i].frequency, semitones);
      });
    });
  });

  test('a pitch change applies from the next note on', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('polyrhythm');
    reference.start();
    reference.step(3000);

    const page = loadPage('polyrhythm');
    page.start();
    page.step(1500);
    const before = page.tones.length;
    page.setRange('pitch', -12);
    page.step(1500);

    assert.ok(before > 0 && before < reference.tones.length, 'notes fall on both sides of the change');
    page.tones.forEach((tone, i) => {
      assertTransposed(tone.frequency, reference.tones[i].frequency, i < before ? 0 : -12);
    });
  });

  test('a slider position the browser restored drives the simulation from the first frame', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('polyrhythm');
    reference.start();
    reference.step(999);

    const restored = loadPage('polyrhythm', (doc) => {
      (doc.getElementById('speed') as HTMLInputElement).value = '0.5';
    });
    assert.equal(restored.document.getElementById('speed-value')?.textContent, '0.5x');
    restored.start();
    restored.step(1999);

    assertSamePositions(restored.positions(), reference.positions());
  });
});

describe('/posts/pendulum-wave/ simulation', () => {
  test('at 0.5x, every pendulum reaches in twice the frames exactly where it is at 1x', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('pendulum');
    reference.setRange('speed', 1);
    reference.start();
    reference.step(2401);

    // The first frame only reads the clock: 2400 frames at 1x, 4800 at 0.5x.
    const halved = loadPage('pendulum');
    halved.setRange('speed', 0.5);
    halved.start();
    halved.step(4801);

    assert.ok(reference.tones.length > 30, 'the run should span many center crossings');
    assertSamePositions(halved.positions(), reference.positions());
  });

  test('changing speed mid-swing keeps every pendulum in phase', (t) => {
    const loadPage = pageLoader(t);
    // pendulum-wave's first frame only reads the clock, so step(n + 1) runs n.
    const reference = loadPage('pendulum');
    reference.setRange('speed', 1);
    reference.start();
    reference.step(1201);

    // 600 frames at 1x + 1500 at 0.2x + 1200 at 0.25x = 1200 frames' worth at 1x.
    const varied = loadPage('pendulum');
    varied.setRange('speed', 1);
    varied.start();
    varied.step(601);
    varied.setRange('speed', 0.2);
    varied.step(1500);
    varied.setRange('speed', 0.25);
    varied.step(1200);

    assertSamePositions(varied.positions(), reference.positions());
  });

  test('every crossing interval scales by 1/speed and keeps its ratio to the others', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('pendulum');
    reference.setRange('speed', 1);
    reference.start();
    reference.step(1440);
    const referenceIntervals = meanIntervals(fundamentals(reference.tones));
    assert.equal(referenceIntervals.length, 15, 'all 15 pendulums should cross the center');

    [0.2, 0.5].forEach((speed) => {
      const page = loadPage('pendulum');
      page.setRange('speed', speed);
      page.start();
      page.step(Math.round(1440 / speed));
      assertIntervalsScaled(meanIntervals(fundamentals(page.tones)), referenceIntervals, speed);
    });
  });

  test('pitch transposes every note by the same interval and leaves the timing alone', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('pendulum');
    reference.setRange('speed', 1);
    reference.start();
    reference.step(1440);

    [-24, -5, 12].forEach((semitones) => {
      const page = loadPage('pendulum');
      page.setRange('speed', 1);
      page.setRange('pitch', semitones);
      page.start();
      page.step(1440);

      const notes = fundamentals(page.tones);
      const referenceNotes = fundamentals(reference.tones);
      assert.equal(notes.length, referenceNotes.length, `${semitones} st: same number of notes`);
      notes.forEach((note, i) => {
        assert.equal(note.frame, referenceNotes[i].frame, `${semitones} st: note ${i} on the same frame`);
        assertTransposed(note.frequency, referenceNotes[i].frequency, semitones);
      });
    });
  });

  test('a slider position the browser restored drives the simulation from the first frame', (t) => {
    const loadPage = pageLoader(t);
    const reference = loadPage('pendulum');
    reference.setRange('speed', 1);
    reference.start();
    reference.step(601);

    const restored = loadPage('pendulum', (doc) => {
      (doc.getElementById('speed') as HTMLInputElement).value = '0.5';
    });
    assert.equal(restored.document.getElementById('speed-value')?.textContent, '0.5x');
    restored.start();
    restored.step(1201);

    assertSamePositions(restored.positions(), reference.positions());
  });
});
