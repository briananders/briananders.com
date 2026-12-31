import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { TestContext } from 'node:test';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { DOMWindow } from 'jsdom';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(import.meta.dirname, '../..');
const browserSourceRoot = path.join(projectRoot, 'src/ts') + path.sep;

/** One recorded canvas call, with the drawing styles in effect when it was made. */
export interface CanvasCall {
  method: string;
  args: unknown[];
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: unknown;
}

/** A stand-in 2D context that records every drawing call. */
export interface RecordingContext {
  canvas: HTMLCanvasElement;
  calls: CanvasCall[];
  /** Returns the recorded calls to one method. */
  callsTo: (method: string) => CanvasCall[];
  [property: string]: unknown;
}

export interface LoadPageOptions {
  /** Entry script or module, relative to `src/ts/`. */
  script: string;
  /** Page whose committed golden HTML becomes the document, such as `/posts/yahtzee/`. */
  goldenPath?: string;
  /** Body markup to use instead of a golden page. */
  body?: string;
  /** Document URL. Defaults to the golden path on localhost. */
  url?: string;
  /** Replaces the default seeded `Math.random`. */
  random?: () => number;
  /** Media queries that match. Every other query doesn't. */
  matchingMedia?: string[];
  /** Installs extra stubs on the window before the script loads. */
  setup?: (window: DOMWindow) => void;
}

export interface BrowserPage {
  window: DOMWindow;
  document: Document;
  /** Whatever the script assigned to `module.exports`. */
  exports: unknown;
  /** Uncaught page errors. Any left at the end fail the test, so empty it after asserting on one. */
  errors: Error[];
  /** Returns the first match, failing the test when there is none. */
  query: <T extends Element = HTMLElement>(selector: string) => T;
  /** Returns the recording context of a canvas. */
  context: (selector?: string) => RecordingContext;
  /** Dispatches a bubbling, cancelable event, with extra properties copied onto it. */
  fire: (target: EventTarget, type: string, properties?: Record<string, unknown>) => Event;
  /** Sets a form control's value and fires `input` and `change`. */
  setValue: (selector: string, value: string) => void;
  /** Advances timers, `Date` and `performance.now()`. */
  tick: (milliseconds: number) => void;
  /** Runs animation frames, advancing the clock before each. */
  runFrames: (count?: number, millisecondsPerFrame?: number) => void;
  /** Number of animation frame callbacks waiting to run. */
  pendingFrames: () => number;
  /** Lets settled promises run their callbacks. */
  flush: () => Promise<void>;
}

const CANVAS_METHODS = [
  'arc', 'arcTo', 'beginPath', 'bezierCurveTo', 'clearRect', 'clip', 'closePath', 'drawImage', 'ellipse', 'fill',
  'fillRect', 'fillText', 'lineTo', 'moveTo', 'putImageData', 'quadraticCurveTo', 'rect', 'resetTransform', 'restore',
  'rotate', 'save', 'scale', 'setLineDash', 'setTransform', 'stroke', 'strokeRect', 'strokeText', 'transform',
  'translate'
];

// The window carries its own copies of the language built-ins. Exposing those
// would make `instanceof Array` and similar checks fail across realms.
const LANGUAGE_GLOBALS = new Set<string>(vm.runInNewContext('Object.getOwnPropertyNames(globalThis)'));

// Node's versions stay in place so mocked timers and console reach the page.
const NODE_GLOBALS = new Set([
  'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone'
]);

/** Minimal `ImageData` supporting both constructor signatures. */
class ImageDataStub {
  data: Uint8ClampedArray;
  width: number;
  height: number;

  constructor(first: Uint8ClampedArray | number, second: number, third?: number) {
    if (typeof first === 'number') {
      this.width = first;
      this.height = second;
      this.data = new Uint8ClampedArray(first * second * 4);
      return;
    }
    this.data = first;
    this.width = second;
    this.height = third ?? first.length / 4 / second;
  }
}

/** Minimal `Path2D` that keeps the path it was built from. */
class Path2DStub {
  source: unknown;

  constructor(source?: unknown) {
    this.source = source;
  }
}

/**
 * Creates a 2D context that records drawing calls instead of rasterizing them.
 */
function createRecordingContext(canvas: HTMLCanvasElement): RecordingContext {
  const calls: CanvasCall[] = [];
  const context: RecordingContext = {
    canvas,
    calls,
    callsTo: (method) => calls.filter((call) => call.method === method),
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    createImageData: (width: number, height: number) => new ImageDataStub(width, height),
    getImageData: (_x: number, _y: number, width: number, height: number) => new ImageDataStub(width, height),
    measureText: (text: string) => ({ width: text.length * 10 }),
  };
  CANVAS_METHODS.forEach((method) => {
    context[method] = (...args: unknown[]): void => {
      const { fillStyle, strokeStyle, lineWidth } = context;
      calls.push({ method, args, fillStyle, strokeStyle, lineWidth });
    };
  });
  return context;
}

/**
 * Returns a repeatable random number generator (mulberry32).
 */
function createSeededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Exposes the window's properties as globals, as a browser does, and restores the originals after the test.
 */
function exposeWindowGlobals(t: TestContext, window: DOMWindow): void {
  const originals = new Map<string, PropertyDescriptor | undefined>();

  /** Defines one global, remembering what it replaced. */
  const define = (name: string, descriptor: PropertyDescriptor): void => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    if (original && !original.configurable) return;
    originals.set(name, original);
    Object.defineProperty(globalThis, name, { ...descriptor, configurable: true, enumerable: true });
  };

  Object.getOwnPropertyNames(window)
    .filter((name) => !LANGUAGE_GLOBALS.has(name) && !NODE_GLOBALS.has(name))
    .forEach((name) => {
      // Accessors keep bare names such as `innerWidth` in step with the window.
      define(name, {
        get: () => Reflect.get(window, name),
        set: (value: unknown) => {
          Reflect.set(window, name, value);
        },
      });
    });

  t.after(() => {
    originals.forEach((original, name) => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  });
}

/**
 * Reads the document markup for a page: its golden build, or a bare body.
 */
function readMarkup({ goldenPath, body = '' }: LoadPageOptions): string {
  if (goldenPath) {
    return readFileSync(path.join(projectRoot, 'golden', goldenPath, 'index.html'), 'utf8');
  }
  return `<!DOCTYPE html><html><head></head><body>${body}</body></html>`;
}

/**
 * Loads a browser script from `src/ts/` against a jsdom page, with a controllable
 * clock, animation frames, randomness and canvas. The clock starts at 0, and
 * `document-ready` callbacks have already run when it resolves.
 *
 * Scripts in the page's own markup don't run, so only `script` is under test.
 */
export async function loadPage(t: TestContext, options: LoadPageOptions): Promise<BrowserPage> {
  const errors: Error[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error: Error) => errors.push(error));

  const url = options.url ?? `http://localhost${options.goldenPath ?? '/'}`;
  const { window } = new JSDOM(readMarkup(options), { url, virtualConsole, pretendToBeVisual: false });
  const { document } = window;
  if (document.readyState !== 'complete') {
    await new Promise((resolve) => {
      window.addEventListener('load', resolve, { once: true });
    });
  }

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
  t.mock.method(Math, 'random', options.random ?? createSeededRandom(1));
  t.mock.method(console, 'log', () => {});

  let nextFrameId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const contexts = new WeakMap<HTMLCanvasElement, RecordingContext>();

  /** Returns a canvas's context, creating it on first use as browsers do. */
  const contextOf = (canvas: HTMLCanvasElement): RecordingContext => {
    const context = contexts.get(canvas) ?? createRecordingContext(canvas);
    contexts.set(canvas, context);
    return context;
  };

  Object.assign(window, {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (id: NodeJS.Timeout) => clearInterval(id),
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = nextFrameId;
      nextFrameId += 1;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    matchMedia: (media: string) => Object.assign(new window.EventTarget(), {
      media,
      matches: (options.matchingMedia ?? []).includes(media),
      addListener: () => {},
      removeListener: () => {},
    }),
    scrollTo: () => {},
    ImageData: ImageDataStub,
    Path2D: Path2DStub,
  });
  Object.defineProperty(window.performance, 'now', { value: () => Date.now(), configurable: true });
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value(this: HTMLCanvasElement, type: string) {
      if (type !== '2d') return null;
      return contextOf(this);
    },
  });
  options.setup?.(window);
  exposeWindowGlobals(t, window);

  t.after(() => {
    window.close();
    assert.deepEqual(errors, [], 'the page threw uncaught errors');
  });

  // Page scripts keep state at module level, so each load needs fresh copies.
  Object.keys(require.cache)
    .filter((file) => file.startsWith(browserSourceRoot))
    .forEach((file) => {
      delete require.cache[file];
    });

  /** Returns the first match, failing the test when there is none. */
  const query = <T extends Element = HTMLElement>(selector: string): T => {
    const element = document.querySelector<T>(selector);
    assert.ok(element, `expected an element matching ${selector}`);
    return element;
  };

  /** Dispatches a bubbling, cancelable event with extra properties. */
  const fire = (target: EventTarget, type: string, properties: Record<string, unknown> = {}): Event => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.entries(properties).forEach(([name, value]) => {
      Object.defineProperty(event, name, { value, configurable: true });
    });
    target.dispatchEvent(event);
    return event;
  };

  const exports: unknown = require(path.join(browserSourceRoot, options.script));
  // document-ready defers its callback by 1ms once the document has loaded.
  t.mock.timers.tick(1);

  return {
    window,
    document,
    exports,
    errors,
    query,
    fire,
    context: (selector = 'canvas') => contextOf(query<HTMLCanvasElement>(selector)),
    setValue: (selector, value) => {
      const control = query<HTMLInputElement>(selector);
      control.value = value;
      fire(control, 'input');
      fire(control, 'change');
    },
    tick: (milliseconds) => t.mock.timers.tick(milliseconds),
    runFrames: (count = 1, millisecondsPerFrame = 16) => {
      for (let frame = 0; frame < count; frame += 1) {
        t.mock.timers.tick(millisecondsPerFrame);
        // Callbacks requested during a frame belong to the next one.
        const callbacks = [...frames.entries()];
        callbacks.forEach(([id, callback]) => {
          // An earlier callback in the same frame may have cancelled this one.
          if (frames.delete(id)) callback(Date.now());
        });
      }
    },
    pendingFrames: () => frames.size,
    flush: () => new Promise((resolve) => {
      setImmediate(resolve);
    }),
  };
}

/**
 * Loads a stylesheet link the way a browser loads the site's `<link rel="preload">` tags: one `load`
 * event when the file has downloaded, and another once it is applied as a stylesheet.
 */
export function loadStylesheet(page: BrowserPage, link: Element): void {
  page.fire(link, 'load');
  Object.defineProperty(link, 'sheet', { value: {}, configurable: true });
  page.fire(link, 'load');
}
