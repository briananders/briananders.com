import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import type { DOMWindow } from 'jsdom';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';
import type { RenderJob, RenderStripResult } from '../src/ts/posts/fractal-viewer/core.ts';

interface Size {
  width: number;
  height: number;
}

interface ViewerOptions {
  size?: Size;
  hash?: string;
  setup?: (window: DOMWindow) => void;
}

interface SavedView {
  fractal: string;
  cx: number;
  cy: number;
  span: number;
  palette: string;
}

/** A worker stand-in whose replies the test delivers by hand. */
interface WorkerStub {
  jobs: RenderJob[];
  onmessage: ((event: { data: RenderStripResult }) => void) | null;
}

const goldenPath = '/posts/fractal-viewer/';
const MANDELBROT = { cx: -0.65, cy: 0, span: 2.6 };

/** Loads the viewer with a canvas displayed at a fixed size, offset from the window's corner. */
async function loadViewer(t: TestContext, options: ViewerOptions = {}): Promise<BrowserPage> {
  const size = options.size ?? { width: 60, height: 40 };
  return loadPage(t, {
    goldenPath,
    script: 'posts/fractal-viewer/index.ts',
    url: `http://localhost${goldenPath}${options.hash ?? ''}`,
    setup: (window) => {
      const { prototype } = window.HTMLCanvasElement;
      Object.defineProperty(prototype, 'getBoundingClientRect', {
        value: () => ({ left: 10, top: 20, width: size.width, height: size.height }),
      });
      Object.defineProperty(prototype, 'clientHeight', { get: () => size.height });
      Object.defineProperty(prototype, 'setPointerCapture', { value: () => {} });
      options.setup?.(window);
    },
  });
}

/** Renders the pending frame, waits for the address to update and parses the view out of it. */
function savedView({ runFrames, tick, window }: BrowserPage): SavedView {
  runFrames(1);
  tick(400);
  const [fractal, cx, cy, span, palette] = window.location.hash.slice(1).split('/');
  return { fractal, cx: Number(cx), cy: Number(cy), span: Number(span), palette };
}

/** Asserts a view's center and span, allowing for float rounding. */
function assertView(actual: SavedView, expected: { cx: number; cy: number; span: number }): void {
  (['cx', 'cy', 'span'] as const).forEach((key) => {
    assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key} was ${actual[key]}, expected ${expected[key]}`);
  });
}

/** Installs a Worker stub and returns the workers created and the source they were built from. */
function stubWorkers(window: DOMWindow, cores: number): { workers: WorkerStub[]; source: () => string } {
  const workers: WorkerStub[] = [];
  let source = '';

  /** Records jobs instead of rendering them. */
  class RecordingWorker implements WorkerStub {
    jobs: RenderJob[] = [];
    onmessage: WorkerStub['onmessage'] = null;

    constructor(url: string) {
      assert.equal(url, 'blob:fractal-core');
      workers.push(this);
    }

    postMessage(job: RenderJob): void {
      this.jobs.push(job);
    }
  }

  /** Keeps the text the worker script is built from. */
  class RecordingBlob {
    constructor(parts: string[]) {
      source = parts.join('');
    }
  }

  Object.assign(window, { Worker: RecordingWorker, Blob: RecordingBlob });
  Object.assign(window.URL, { createObjectURL: () => 'blob:fractal-core' });
  Object.defineProperty(window.navigator, 'hardwareConcurrency', { value: cores });
  return { workers, source: () => source };
}

/** Replies to a worker's latest job with a blank strip. */
function finishJob(worker: WorkerStub): void {
  const job = worker.jobs.at(-1);
  assert.ok(job, 'the worker has a job');
  const { id, y0, rows, width } = job;
  worker.onmessage?.({ data: { id, y0, rows, width, pixels: new Uint8ClampedArray(width * rows * 4) } });
}

describe('fractal viewer rendering', () => {
  test('renders three passes on the main thread when workers are unavailable', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.context('.fractal-viewer canvas');
    assert.deepEqual([canvas.canvas.width, canvas.canvas.height], [60, 40]);

    page.runFrames(1);
    page.tick(50);
    const strips = canvas.callsTo('putImageData');
    // 40 rows in strips of 48, then 18, then 6.
    assert.equal(strips.length, 1 + 3 + 7);
    const fullResolutionTops = strips.slice(4).map(({ args }) => args[2]);
    assert.equal(fullResolutionTops[0], 18, 'the center strip comes first');
    assert.deepEqual(fullResolutionTops.map(Number).sort((a, b) => a - b), [0, 6, 12, 18, 24, 30, 36]);
    assert.equal(page.query('.status').textContent, '');
    assert.equal(page.query('.fractal-viewer').classList.contains('is-rendering'), false);
  });

  test('describes the current view next to the controls', async (t) => {
    const page = await loadViewer(t);
    page.runFrames(1);
    assert.equal(page.query('.hud').textContent, 'Zoom 1.00×·200 iterations·−0.650 + 0.000i');
  });

  test('workers share strips from the center outward and report progress', async (t) => {
    let pool = { workers: [] as WorkerStub[], source: () => '' };
    const page = await loadViewer(t, {
      size: { width: 60, height: 120 },
      setup: (window) => {
        pool = stubWorkers(window, 3);
      },
    });
    const canvas = page.context('.fractal-viewer canvas');
    page.runFrames(1);
    assert.equal(pool.workers.length, 2, 'one core is left for the page');
    assert.deepEqual(pool.workers.map(({ jobs }) => jobs.map(({ y0, rows, step }) => [y0, rows, step])), [
      [[48, 48, 8]],
      [[0, 48, 8]]
    ]);

    finishJob(pool.workers[0]);
    assert.deepEqual(canvas.callsTo('putImageData')[0].args.slice(1), [0, 48]);
    assert.equal(pool.workers[0].jobs[1].y0, 96, 'the idle worker takes the last strip');
    // One of 3 + 7 + 20 strips is done.
    assert.equal(page.query('.status').textContent, 'Rendering 3%');
    assert.ok(page.query('.fractal-viewer').classList.contains('is-rendering'));

    finishJob(pool.workers[1]);
    assert.equal(pool.workers[1].jobs.length, 1, 'the next pass waits for every strip');
    finishJob(pool.workers[0]);
    assert.equal(pool.workers[0].jobs.at(-1)?.step, 3);
  });

  test('the worker script renders the jobs it receives', async (t) => {
    let pool = { workers: [] as WorkerStub[], source: () => '' };
    const page = await loadViewer(t, {
      setup: (window) => {
        pool = stubWorkers(window, 64);
      },
    });
    page.runFrames(1);
    assert.equal(pool.workers.length, 8, 'the pool is capped');

    const replies: Array<{ result: RenderStripResult; transfer: ArrayBuffer[] }> = [];
    const scope: { onmessage?: (event: { data: RenderJob }) => void; postMessage: unknown } = {
      postMessage: (result: RenderStripResult, transfer: ArrayBuffer[]) => replies.push({ result, transfer }),
    };
    // An empty context proves the script needs nothing from the page bundle.
    vm.runInNewContext(pool.source(), { self: scope });
    const [job] = pool.workers[0].jobs;
    scope.onmessage?.({ data: job });

    const [{ result, transfer }] = replies;
    assert.equal(result.id, job.id);
    assert.equal(result.pixels.length, 60 * 40 * 4);
    assert.equal(transfer[0], result.pixels.buffer, 'pixels are transferred, not copied');
  });

  test('strips from an abandoned view are dropped', async (t) => {
    let pool = { workers: [] as WorkerStub[], source: () => '' };
    const page = await loadViewer(t, {
      setup: (window) => {
        pool = stubWorkers(window, 2);
      },
    });
    const canvas = page.context('.fractal-viewer canvas');
    page.runFrames(1);
    page.query('[data-action="zoom-in"]').click();
    page.runFrames(1);

    finishJob(pool.workers[0]);
    assert.equal(canvas.callsTo('putImageData').length, 0);
    finishJob(pool.workers[1]);
    assert.equal(canvas.callsTo('putImageData').length, 1, 'the new view still renders');
  });

  test('zooming stretches the last image until new pixels arrive', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.context('.fractal-viewer canvas');
    page.runFrames(1);
    page.query('[data-action="zoom-in"]').click();
    page.runFrames(1);
    assert.deepEqual(canvas.callsTo('drawImage')[0].args.slice(1), [-30, -20, 120, 80]);

    page.setValue('#fractal-select', 'koch');
    page.runFrames(1);
    assert.equal(canvas.callsTo('drawImage').length, 1, 'a different fractal has nothing to reuse');
  });

  test('a jump too large to preview starts from the workers alone', async (t) => {
    const page = await loadViewer(t);
    page.runFrames(1);
    page.window.location.hash = '#mandelbrot/0/0/0.001/deco';
    page.fire(page.window, 'hashchange');
    page.runFrames(1);
    assert.equal(page.context('.fractal-viewer canvas').callsTo('drawImage').length, 0);
  });

  test('a hidden canvas renders nothing until it has a size', async (t) => {
    const size = { width: 0, height: 0 };
    let observed: Element | null = null;
    let notifyResize = (): void => {};

    /** Hands the resize callback to the test. */
    class ResizeObserverStub {
      constructor(callback: () => void) {
        notifyResize = callback;
      }

      observe(element: Element): void {
        observed = element;
      }
    }
    const page = await loadViewer(t, {
      size,
      setup: (window) => {
        Object.assign(window, { ResizeObserver: ResizeObserverStub });
      },
    });
    page.runFrames(1);
    assert.equal(observed, page.query('.fractal-viewer canvas'));
    assert.equal(page.query('.hud').textContent, '');

    Object.assign(size, { width: 30, height: 30 });
    notifyResize();
    page.runFrames(1);
    assert.match(page.query('.hud').textContent ?? '', /^Zoom/);
    notifyResize();
    assert.equal(page.pendingFrames(), 0, 'an unchanged size renders nothing new');
  });

  test('high-density screens render at up to twice the displayed size', async (t) => {
    const page = await loadViewer(t, {
      setup: (window) => {
        Object.defineProperty(window, 'devicePixelRatio', { value: 3 });
      },
    });
    assert.equal(page.query<HTMLCanvasElement>('.fractal-viewer canvas').width, 120);
  });
});

describe('fractal viewer selection', () => {
  test('lists the catalog in groups and describes the chosen fractal', async (t) => {
    const page = await loadViewer(t);
    const groups = Array.from(page.document.querySelectorAll('#fractal-select optgroup'));
    assert.deepEqual(groups.map((group) => [group.getAttribute('label'), group.children.length]), [
      ['Escape-time', 8],
      ['Self-similar', 4]
    ]);

    page.setValue('#fractal-select', 'burning-ship');
    const link = page.query<HTMLAnchorElement>('.fractal-equation .reference');
    assert.equal(link.textContent, 'More about the Burning Ship');
    assert.equal(link.href, 'https://en.wikipedia.org/wiki/Burning_Ship_fractal');
    assert.match(page.query('.fractal-equation .caption').textContent ?? '', /sails upright/);
    page.runFrames(1);
    assert.match(page.query('.hud').textContent ?? '', /−0\.400 − 0\.550i$/, 'the flipped axis reads as negative');

    page.setValue('#fractal-select', 'carpet');
    page.runFrames(1);
    assert.doesNotMatch(page.query('.hud').textContent ?? '', /iterations/);
  });

  test('the address restores the fractal, position and colors', async (t) => {
    const page = await loadViewer(t, { hash: '#julia/0.25/-0.5/0.01/fire' });
    assert.equal(page.query<HTMLSelectElement>('#fractal-select').value, 'julia');
    assert.equal(page.query<HTMLSelectElement>('#palette-select').value, 'fire');
    const view = savedView(page);
    assertView(view, { cx: 0.25, cy: -0.5, span: 0.01 });
    assert.equal(view.palette, 'fire');
  });

  test('bad addresses fall back to defaults', async (t) => {
    const page = await loadViewer(t, { hash: '#nonsense/1/1/1/fire' });
    const first = savedView(page);
    assert.equal(first.fractal, 'mandelbrot');
    assert.equal(first.palette, 'deco');
    assertView(first, MANDELBROT);

    ['#mandelbrot/1/x/1/neon', '#mandelbrot/1/1/-2/deco', '#mandelbrot'].forEach((hash) => {
      page.window.location.hash = hash;
      page.fire(page.window, 'hashchange');
      const view = savedView(page);
      assertView(view, MANDELBROT);
      assert.equal(view.palette, 'deco');
    });
  });

  test('changing colors keeps the position', async (t) => {
    const page = await loadViewer(t, { hash: '#julia/0.25/-0.5/0.01/fire' });
    page.setValue('#palette-select', 'ocean');
    const view = savedView(page);
    assert.equal(view.palette, 'ocean');
    assertView(view, { cx: 0.25, cy: -0.5, span: 0.01 });
  });
});

describe('fractal viewer navigation', () => {
  test('toolbar buttons pan by a quarter of the shorter side, zoom and reset', async (t) => {
    const page = await loadViewer(t);
    const quarter = MANDELBROT.span / 4;
    const steps: Array<[string, { cx: number; cy: number; span: number }]> = [
      ['up', { ...MANDELBROT, cy: quarter }],
      ['down', MANDELBROT],
      ['left', { ...MANDELBROT, cx: MANDELBROT.cx - quarter }],
      ['right', MANDELBROT],
      ['zoom-in', { ...MANDELBROT, span: 1.3 }],
      ['zoom-out', MANDELBROT],
      ['zoom-out', { ...MANDELBROT, span: 5.2 }],
      ['reset', MANDELBROT]
    ];
    steps.forEach(([action, expected]) => {
      page.query(`[data-action="${action}"]`).click();
      assertView(savedView(page), expected);
    });
  });

  test('zooming out stops at a quarter of the default zoom', async (t) => {
    const page = await loadViewer(t);
    for (let click = 0; click < 5; click += 1) page.query('[data-action="zoom-out"]').click();
    assertView(savedView(page), { ...MANDELBROT, span: 10.4 });
    assert.match(page.query('.hud').textContent ?? '', /^Zoom 0\.25×/);
  });

  test('zooming in raises the iteration budget and stops at the float64 limit', async (t) => {
    const page = await loadViewer(t);
    for (let click = 0; click < 10; click += 1) page.query('[data-action="zoom-in"]').click();
    page.runFrames(1);
    assert.match(page.query('.hud').innerHTML, /^Zoom 1\.0 × 10<sup>3<\/sup>×.*800 iterations/);

    for (let click = 0; click < 60; click += 1) page.query('[data-action="zoom-in"]').click();
    page.runFrames(1);
    assert.match(page.query('.hud').textContent ?? '', /float64 precision limit$/);
    const { span } = savedView(page);
    page.query('[data-action="zoom-in"]').click();
    assert.equal(savedView(page).span, span);
  });

  test('the wheel zooms around the cursor in any delta mode', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.query('.fractal-viewer canvas');
    // The canvas's top-left corner is at (10, 20) in the window.
    const corner = { clientX: 10, clientY: 20 };
    const wheel = page.fire(canvas, 'wheel', { ...corner, deltaY: -100, deltaMode: 0 });
    assert.ok(wheel.defaultPrevented, 'the page must not scroll');
    const zoomed = savedView(page);
    const span = MANDELBROT.span * Math.exp(-0.2);
    assert.ok(Math.abs(zoomed.span - span) < 1e-9);
    // The corner's world point stays put: the canvas is 1.5 spans wide.
    assert.ok(Math.abs(zoomed.cx - zoomed.span * 0.75 - (MANDELBROT.cx - MANDELBROT.span * 0.75)) < 1e-9);
    assert.ok(Math.abs(zoomed.cy + zoomed.span / 2 - MANDELBROT.span / 2) < 1e-9);

    page.fire(canvas, 'wheel', { ...corner, deltaY: 1, deltaMode: 1 });
    const afterLine = savedView(page).span;
    assert.ok(Math.abs(afterLine - span * Math.exp(0.066)) < 1e-9, 'a line counts as 33 pixels');
    page.fire(canvas, 'wheel', { ...corner, deltaY: -1, deltaMode: 2 });
    const afterPage = savedView(page).span;
    assert.ok(Math.abs(afterPage - afterLine * Math.exp(-0.08)) < 1e-9, 'a page counts as the canvas height');
    page.fire(canvas, 'wheel', { ...corner, deltaY: -99999, deltaMode: 0 });
    assert.ok(Math.abs(savedView(page).span - afterPage * Math.exp(-0.6)) < 1e-9, 'one event is limited to 300 pixels');
  });

  test('double-click zooms in and shift double-click zooms out', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.query('.fractal-viewer canvas');
    const center = { clientX: 40, clientY: 40 };
    page.fire(canvas, 'dblclick', { ...center, shiftKey: false });
    assertView(savedView(page), { ...MANDELBROT, span: 1.3 });
    page.fire(canvas, 'dblclick', { ...center, shiftKey: true });
    assertView(savedView(page), MANDELBROT);
  });

  test('dragging moves the content with the pointer until it is released', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.query('.fractal-viewer canvas');
    const viewer = page.query('.fractal-viewer');
    page.fire(canvas, 'pointermove', { pointerId: 1, clientX: 50, clientY: 50 });
    assertView(savedView(page), MANDELBROT);

    page.fire(canvas, 'pointerdown', { pointerId: 1, clientX: 20, clientY: 30 });
    assert.ok(viewer.classList.contains('is-dragging'));
    page.fire(canvas, 'pointermove', { pointerId: 1, clientX: 30, clientY: 50 });
    const dragged = { ...MANDELBROT, cx: MANDELBROT.cx - 10 * 0.065, cy: 20 * 0.065 };
    assertView(savedView(page), dragged);

    page.fire(canvas, 'pointerup', { pointerId: 1 });
    assert.equal(viewer.classList.contains('is-dragging'), false);
    page.fire(canvas, 'pointermove', { pointerId: 1, clientX: 90, clientY: 90 });
    assertView(savedView(page), dragged);
  });

  test('pinching zooms by the change in spread, and one finger can keep dragging', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.query('.fractal-viewer canvas');
    const viewer = page.query('.fractal-viewer');
    page.fire(canvas, 'pointerdown', { pointerId: 1, clientX: 30, clientY: 40 });
    page.fire(canvas, 'pointerdown', { pointerId: 2, clientX: 50, clientY: 40 });
    page.fire(canvas, 'pointermove', { pointerId: 1, clientX: 20, clientY: 40 });
    page.fire(canvas, 'pointermove', { pointerId: 2, clientX: 60, clientY: 40 });
    // The spread doubled and the midpoint came back to the canvas center.
    const pinched = savedView(page);
    assert.ok(Math.abs(pinched.span - 1.3) < 1e-9);

    page.fire(canvas, 'pointercancel', { pointerId: 2 });
    assert.ok(viewer.classList.contains('is-dragging'));
    page.fire(canvas, 'pointermove', { pointerId: 1, clientX: 30, clientY: 40 });
    const dragged = savedView(page);
    assert.equal(dragged.span, pinched.span, 'one finger only pans');
    assert.ok(Math.abs(dragged.cx - (pinched.cx - 10 * (1.3 / 40))) < 1e-9);
  });

  test('keys pan by an eighth, zoom by half again and reset', async (t) => {
    const page = await loadViewer(t);
    const canvas = page.query('.fractal-viewer canvas');
    const eighth = MANDELBROT.span / 8;
    const zoomedIn = { ...MANDELBROT, span: MANDELBROT.span / 1.5 };
    const steps: Array<[string, { cx: number; cy: number; span: number }]> = [
      ['ArrowUp', { ...MANDELBROT, cy: eighth }],
      ['ArrowDown', MANDELBROT],
      ['ArrowLeft', { ...MANDELBROT, cx: MANDELBROT.cx - eighth }],
      ['ArrowRight', MANDELBROT],
      ['+', zoomedIn],
      ['-', MANDELBROT],
      ['=', zoomedIn],
      ['_', MANDELBROT],
      ['+', zoomedIn],
      ['0', MANDELBROT]
    ];
    steps.forEach(([key, expected]) => {
      assert.ok(page.fire(canvas, 'keydown', { key }).defaultPrevented);
      assertView(savedView(page), expected);
    });
    assert.equal(page.fire(canvas, 'keydown', { key: 'Tab' }).defaultPrevented, false, 'other keys keep working');
  });
});
