import http from 'node:http';
import { text } from 'node:stream/consumers';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';

/** Properties of a page that browser code passed to `evaluate` reads as globals. */
const PAGE_GLOBALS = ['window', 'document', 'getComputedStyle', 'HTMLElement', 'SVGElement', 'setTimeout'];
const DEFAULT_PAGE_HEIGHT = 1000;

type Listener = (payload: unknown) => void;
type PageFunction = (...args: unknown[]) => unknown;
type RouteHandler = (route: FakeRoute) => Promise<unknown>;

export interface FakeRoute {
  request: () => { url: () => string };
  abort: () => Promise<void>;
  continue: () => Promise<void>;
  fetch: () => Promise<unknown>;
  fulfill: (options: { response: unknown }) => Promise<void>;
}

interface ContextOptions {
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  colorScheme: string;
}

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FakeBrowserOptions {
  /** Emits page events such as `pageerror` once a page has loaded. */
  onLoad?: (page: FakePage) => void;
  /** Rejects the wait for network idle, as a page that keeps polling does. */
  neverIdle?: boolean;
  /** Color every screenshot is filled with. */
  color?: string;
}

/**
 * Requests a local URL on its own connection. Unlike `fetch`, it leaves no keep-alive
 * timers behind that would fire early while `evaluate` replaces `setTimeout`.
 */
function getLocal(url: string): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    http.get(url, { agent: false }, resolve).on('error', reject);
  });
}

/** A Playwright page backed by jsdom, which lays elements out from `data-box="x,y,width,height"`. */
export class FakePage {
  readonly options: ContextOptions;
  readonly settings: FakeBrowserOptions;
  /** Interactions in order, such as `['click', '#play']`. */
  readonly actions: unknown[][] = [];
  readonly waits: number[] = [];
  readonly clips: Clip[] = [];
  url = '';
  closed = false;
  dom = new JSDOM('');
  readonly mouse = {
    click: async (x: number, y: number) => { this.actions.push(['mouse.click', x, y]); },
    move: async (x: number, y: number) => { this.actions.push(['mouse.move', x, y]); },
    down: async () => { this.actions.push(['mouse.down']); },
    up: async () => { this.actions.push(['mouse.up']); },
  };
  #listeners = new Map<string, Listener[]>();
  #routeHandler: RouteHandler = async (route) => route.continue();

  constructor(options: ContextOptions, settings: FakeBrowserOptions) {
    this.options = options;
    this.settings = settings;
  }

  /** Registers a page event listener. */
  on(event: string, listener: Listener): void {
    this.#listeners.set(event, [...(this.#listeners.get(event) || []), listener]);
  }

  /** Fires a page event. */
  emit(event: string, payload: unknown): void {
    (this.#listeners.get(event) || []).forEach((listener) => listener(payload));
  }

  /** Stores the request handler every load goes through. */
  async route(_pattern: string, handler: RouteHandler): Promise<void> {
    this.#routeHandler = handler;
  }

  /** Loads a URL from the real local server, then requests each `src` on the page. */
  async goto(url: string): Promise<void> {
    this.url = url;
    const html = await this.#request(url);
    this.dom = new JSDOM(html, { url });
    this.#layOut();
    const sources = Array.from(this.dom.window.document.querySelectorAll<HTMLElement>('[src]'));
    for (const element of sources) {
      await this.#request(new URL(element.getAttribute('src') || '', url).href);
    }
    this.settings.onLoad?.(this);
  }

  /** Sends one request through the route handler; only localhost is ever contacted. */
  async #request(url: string): Promise<string> {
    let body = '';
    const fail = (): void => this.emit('requestfailed', {
      url: () => url, failure: () => ({ errorText: 'net::ERR_FAILED' }),
    });
    await this.#routeHandler({
      request: () => ({ url: () => url }),
      abort: async () => fail(),
      fetch: async () => { throw new Error('fetching through Node is not faked'); },
      fulfill: async () => {},
      continue: async () => {
        if (new URL(url).hostname !== 'localhost') return;
        const response = await getLocal(url);
        body = await text(response);
        this.emit('response', { status: () => response.statusCode, url: () => url });
      },
    });
    return body;
  }

  /** Gives the jsdom window a viewport, scrolling and element boxes. */
  #layOut(): void {
    const { window } = this.dom;
    let scrollY = 0;
    /** Moves the viewport, which shifts every element's box. */
    const scrollTo = (_x: number, y: number): void => { scrollY = y; };
    Object.defineProperties(window, {
      innerWidth: { value: this.options.viewport.width },
      innerHeight: { value: this.options.viewport.height },
      scrollY: { get: () => scrollY },
      scrollTo: { value: scrollTo },
      scrollBy: { value: (x: number, y: number) => scrollTo(x, scrollY + y) },
    });
    Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
    Object.defineProperty(window.document.documentElement, 'scrollHeight', { value: this.#pageHeight() });
    window.Element.prototype.getBoundingClientRect = function boxFromAttribute(this: Element): DOMRect {
      const [x, y, width, height] = (this.getAttribute('data-box') || '0,0,0,0').split(',').map(Number);
      const top = y - scrollY;
      return {
        x, y: top, left: x, top, right: x + width, bottom: top + height, width, height, toJSON: () => ({}),
      };
    };
  }

  /** Reads the page height from `<body data-height>`. */
  #pageHeight(): number {
    return Number(this.dom.window.document.body.dataset.height || DEFAULT_PAGE_HEIGHT);
  }

  /** Settles at once, or rejects for a page that never goes idle. */
  async waitForLoadState(): Promise<void> {
    if (this.settings.neverIdle) throw new Error('Timeout 10000ms exceeded');
  }

  /** Records a wait without waiting. */
  async waitForTimeout(ms: number): Promise<void> {
    this.waits.push(ms);
  }

  /** Runs page code with this page's window as the global scope and timers that fire at once. */
  async evaluate(pageFunction: PageFunction, ...args: unknown[]): Promise<unknown> {
    const { window } = this.dom;
    const values: Record<string, unknown> = {
      window,
      document: window.document,
      getComputedStyle: window.getComputedStyle.bind(window),
      HTMLElement: window.HTMLElement,
      SVGElement: window.SVGElement,
      setTimeout: (callback: () => void) => setImmediate(callback),
    };
    const previous = PAGE_GLOBALS.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
    PAGE_GLOBALS.forEach((key) => {
      Object.defineProperty(globalThis, key, { value: values[key], configurable: true, writable: true });
    });
    try {
      return await pageFunction(...args);
    } finally {
      PAGE_GLOBALS.forEach((key, i) => {
        const descriptor = previous[i];
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
  }

  /** Finds an element and records what is done to it. */
  locator(selector: string): { first: () => Record<string, PageFunction> } {
    /** Returns the element or fails the way a Playwright timeout does. */
    const find = (): Element => {
      const element = this.dom.window.document.querySelector(selector);
      if (!element) throw new Error(`Timeout waiting for ${selector}\nCall log: …`);
      return element;
    };
    /** Builds a method that records its name, selector and arguments. */
    const recorded = (name: string) => async (...args: unknown[]): Promise<void> => {
      find();
      this.actions.push([name, selector, ...args]);
    };
    const element = {
      click: recorded('click'),
      hover: recorded('hover'),
      fill: recorded('fill'),
      press: recorded('press'),
      selectOption: recorded('selectOption'),
      waitFor: async () => { find(); },
      evaluate: (pageFunction: PageFunction, arg: unknown) => this.evaluate(pageFunction, find(), arg),
      boundingBox: async () => {
        const {
          x, y, width, height,
        } = find().getBoundingClientRect();
        if (!width || !height) return null;
        return {
          x, y, width, height,
        };
      },
    };
    return { first: () => element as unknown as Record<string, PageFunction> };
  }

  /** Renders a solid PNG the size of the clip, or of the whole page. */
  async screenshot({ path, clip }: { path?: string; clip?: Clip }): Promise<Buffer> {
    let { width } = this.options.viewport;
    let height = this.#pageHeight();
    if (clip) {
      this.clips.push(clip);
      width = clip.width * this.options.deviceScaleFactor;
      height = clip.height * this.options.deviceScaleFactor;
    }
    const image = sharp({
      create: {
        width, height, channels: 3, background: this.settings.color || '#336699',
      },
    }).png();
    if (path) await image.toFile(path);
    return image.toBuffer();
  }
}

/** A Playwright browser that records its pages. */
export class FakeBrowser {
  readonly pages: FakePage[] = [];
  readonly settings: FakeBrowserOptions;
  closed = false;

  constructor(settings: FakeBrowserOptions = {}) {
    this.settings = settings;
  }

  /** Opens a context that holds one page. */
  async newContext(options: ContextOptions): Promise<{ newPage: () => Promise<FakePage>; close: () => Promise<void> }> {
    const page = new FakePage(options, this.settings);
    this.pages.push(page);
    return {
      newPage: async () => page,
      close: async () => { page.closed = true; },
    };
  }

  /** Marks the browser closed. */
  async close(): Promise<void> {
    this.closed = true;
  }
}
