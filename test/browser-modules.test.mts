import { test, describe } from 'node:test';
import type { Mock, TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, loadStylesheet } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

type ReadyModule = Record<'all' | 'document' | 'styles', (callback: () => void) => void>;

interface AnalyticsModule {
  pushEvent: (event?: { category?: string; action?: string; label?: string }) => void;
  watchElements: () => void;
}

type DataLayer = Array<Record<string, unknown>>;

describe('sticky stacks', () => {
  /** Places of the containers on the page, listed out of visual order. */
  const STACKS = [
    { id: 'lower', top: 300, height: 40 },
    { id: 'upper', top: 0, height: 60 }
  ];

  /**
   * Builds the containers with a fake layout and starts the controller.
   */
  async function loadStacks(t: TestContext): Promise<{ page: BrowserPage; scrollTo: (y: number) => void }> {
    let scrollY = 0;
    const page = await loadPage(t, {
      script: '_modules/sticky-stacky.ts',
      body: STACKS.map(({ id }) => (
        `<div class="sticky-container" id="${id}"><div class="sticky-stacky"></div></div>`
      )).join(''),
      setup: (window) => {
        Object.defineProperty(window, 'pageYOffset', { get: () => scrollY });
        window.Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
          const stack = STACKS.find(({ id }) => id === this.id);
          return { top: (stack?.top ?? 0) - scrollY } as DOMRect;
        };
        Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
          get(this: HTMLElement) {
            return STACKS.find(({ id }) => id === this.parentElement?.id)?.height ?? 0;
          },
        });
      },
    });
    (page.exports as { init: () => void }).init();
    page.tick(100);
    return {
      page,
      scrollTo: (y) => {
        scrollY = y;
        page.fire(page.window, 'scroll');
      },
    };
  }

  /**
   * Returns the ids of the stacks fixed to the top.
   */
  function fixed(page: BrowserPage): string[] {
    return [...page.document.querySelectorAll('.fixed')].map((element) => element.parentElement?.id ?? '');
  }

  /**
   * Returns how far the fixed stacks have slid off the top.
   */
  function slide(page: BrowserPage): string {
    return page.document.documentElement.style.getPropertyValue('--sticky-stacky-transform');
  }

  test('orders stacks by their place on the page and reserves their heights', async (t) => {
    const { page } = await loadStacks(t);
    assert.equal(page.query('#upper .sticky-stacky').style.zIndex, '10000');
    assert.equal(page.query('#lower .sticky-stacky').style.zIndex, '10001');
    assert.equal(page.query('#upper').style.getPropertyValue('--previous-heights'), '0px');
    assert.equal(page.query('#lower').style.getPropertyValue('--previous-heights'), '60px');
    assert.equal(page.query('#lower').style.getPropertyValue('--sticky-container-height'), '40px');
    assert.deepEqual(fixed(page), []);
  });

  test('fixes a stack once it would slide under the ones above it', async (t) => {
    const { page, scrollTo } = await loadStacks(t);
    scrollTo(240);
    assert.deepEqual(fixed(page), ['upper']);
    scrollTo(241);
    assert.deepEqual(fixed(page), ['lower', 'upper']);
    scrollTo(0);
    assert.deepEqual(fixed(page), []);
  });

  test('scrolling down hides all but the last stack, and scrolling up brings them back', async (t) => {
    const { page, scrollTo } = await loadStacks(t);
    scrollTo(400);
    scrollTo(420);
    assert.equal(slide(page), '-20px');
    scrollTo(600);
    assert.equal(slide(page), '-60px', 'only the height above the last stack is hidden');
    scrollTo(590);
    assert.equal(slide(page), '-50px');
    scrollTo(500);
    assert.equal(slide(page), '0px');
  });

  test('reports a container without a sticky child', async (t) => {
    const page = await loadPage(t, {
      script: '_modules/sticky-stacky.ts',
      body: '<div class="sticky-container"></div>',
    });
    assert.throws((page.exports as { init: () => void }).init, /missing a \.sticky-stacky child/);
  });
});

describe('analytics', () => {
  /**
   * Loads the module with an empty data layer and a scrollable page.
   */
  async function loadAnalytics(
    t: TestContext,
    url?: string,
  ): Promise<{ page: BrowserPage; events: DataLayer; analytics: AnalyticsModule }> {
    const events: DataLayer = [];
    const page = await loadPage(t, {
      script: '_modules/analytics.ts',
      url,
      body: '<a href="/posts/">Posts</a><button id="menu"></button><button value="add"></button><input id="name">',
      setup: (window) => {
        Object.assign(window, { dataLayer: events, innerWidth: 800, innerHeight: 600 });
        Object.defineProperty(window.document.documentElement, 'scrollHeight', { value: 1600 });
        // jsdom can't navigate, so links stop at the click.
        window.document.addEventListener('click', (event) => event.preventDefault());
      },
    });
    return { page, events, analytics: page.exports as AnalyticsModule };
  }

  /**
   * Returns the events as category and action pairs.
   */
  function summarize(events: DataLayer): unknown[][] {
    return events.map((event) => [event.gaCategory, event.gaAction]);
  }

  /**
   * Counts the messages logged since the page loaded. `loadPage` already mocks console.log.
   */
  function logCount(): number {
    return (console.log as unknown as Mock<typeof console.log>).mock.callCount();
  }

  test('pushes events to the data layer and logs them during development', async (t) => {
    const { events, analytics } = await loadAnalytics(t);
    analytics.pushEvent({ category: 'nav', action: 'open', label: 'main' });
    analytics.pushEvent();
    assert.deepEqual(events[0], {
      event: 'gaEvent', gaCategory: 'nav', gaAction: 'open', gaLabel: 'main',
    });
    assert.equal(events[1].gaCategory, undefined);
    assert.equal(logCount(), 2);
  });

  test('stays out of the console in production', async (t) => {
    const { events, analytics } = await loadAnalytics(t, 'https://briananders.com/');
    analytics.pushEvent({ category: 'nav', action: 'open' });
    assert.equal(events.length, 1);
    assert.equal(logCount(), 0);
  });

  test('records the viewport size', async (t) => {
    const { events, analytics } = await loadAnalytics(t);
    analytics.watchElements();
    assert.deepEqual(summarize(events), [
      ['viewport width', '800px'],
      ['viewport height', '600px'],
      ['viewport width - height', '800px - 600px']
    ]);
  });

  test('records clicks on links, buttons and inputs', async (t) => {
    const { page, events, analytics } = await loadAnalytics(t);
    analytics.watchElements();
    events.length = 0;
    page.document.querySelectorAll<HTMLElement>('a, button, input').forEach((element) => element.click());
    assert.deepEqual(summarize(events), [
      ['anchor click', 'http://localhost/posts/'],
      ['button click', 'menu'],
      ['button click', 'add'],
      ['input click', 'name']
    ]);
  });

  test('records each tenth of the page once, however the reader scrolls', async (t) => {
    const { page, events, analytics } = await loadAnalytics(t);
    analytics.watchElements();
    events.length = 0;
    // The page scrolls 1000px in total.
    [99, 100, 250, 50, 210, 1000, 1000].forEach((scrollTop) => {
      page.document.documentElement.scrollTop = scrollTop;
      page.fire(page.window, 'scroll');
      if (scrollTop === 99) assert.equal(events.length, 0);
      if (scrollTop === 210) assert.equal(events.length, 2);
    });
    assert.deepEqual(
      events.map((event) => Math.round(parseFloat(String(event.gaAction)))),
      [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    );
  });
});

describe('document ready', () => {
  /**
   * Loads the module with the given body, with some stylesheets already loaded.
   */
  async function loadReady(
    t: TestContext,
    body: string,
    options: { loaded?: string[]; readyState?: string } = {},
  ): Promise<{ page: BrowserPage; ready: ReadyModule }> {
    const page = await loadPage(t, {
      script: '_modules/document-ready.ts',
      body,
      setup: (window) => {
        (options.loaded ?? []).forEach((id) => {
          const link = window.document.getElementById(id);
          assert.ok(link);
          Object.defineProperty(link, 'sheet', { value: {} });
        });
        if (options.readyState) {
          Object.defineProperty(window.document, 'readyState', { value: options.readyState });
        }
      },
    });
    return { page, ready: page.exports as ReadyModule };
  }

  const TWO_SHEETS = '<link id="one" href="one.css"><link id="two" href="two.css?v=2"><link href="icon.svg">';

  test('waits for the document to finish parsing', async (t) => {
    const { page, ready } = await loadReady(t, '', { readyState: 'loading' });
    const callback = t.mock.fn();
    ready.document(callback);
    page.tick(10);
    assert.equal(callback.mock.callCount(), 0);
    page.fire(page.document, 'DOMContentLoaded');
    assert.equal(callback.mock.callCount(), 1);
  });

  test('runs on the next tick, not at once, when the document is already parsed', async (t) => {
    const { page, ready } = await loadReady(t, '', { readyState: 'interactive' });
    const callback = t.mock.fn();
    ready.document(callback);
    assert.equal(callback.mock.callCount(), 0);
    page.tick(1);
    assert.equal(callback.mock.callCount(), 1);
  });

  test('styles waits for the stylesheets still loading', async (t) => {
    const { page, ready } = await loadReady(t, TWO_SHEETS, { loaded: ['one'] });
    const callback = t.mock.fn();
    ready.styles(callback);
    assert.equal(callback.mock.callCount(), 0);
    loadStylesheet(page, page.query('#two'));
    assert.equal(callback.mock.callCount(), 1);
  });

  test('styles runs once when several stylesheets have already loaded', async (t) => {
    const { ready } = await loadReady(t, TWO_SHEETS, { loaded: ['one', 'two'] });
    const callback = t.mock.fn();
    ready.styles(callback);
    assert.equal(callback.mock.callCount(), 1);
  });

  test('styles runs once on a page with no stylesheets', async (t) => {
    const { ready } = await loadReady(t, '<link href="icon.svg">');
    const callback = t.mock.fn();
    ready.styles(callback);
    assert.equal(callback.mock.callCount(), 1);
  });

  test('all runs once, when the document is ready, on a page with no stylesheets', async (t) => {
    const { page, ready } = await loadReady(t, '');
    const callback = t.mock.fn();
    ready.all(callback);
    assert.equal(callback.mock.callCount(), 0);
    page.tick(1);
    assert.equal(callback.mock.callCount(), 1);
  });

  test('styles waits until a preloaded stylesheet is applied, not only downloaded, and runs once', async (t) => {
    const { page, ready } = await loadReady(t, TWO_SHEETS);
    const callback = t.mock.fn();
    ready.styles(callback);

    page.fire(page.query('#one'), 'load');
    page.fire(page.query('#two'), 'load');
    assert.equal(callback.mock.callCount(), 0, 'both files have downloaded, but neither is applied');

    loadStylesheet(page, page.query('#one'));
    page.fire(page.query('#one'), 'load');
    assert.equal(callback.mock.callCount(), 0, 'one stylesheet never counts twice');

    loadStylesheet(page, page.query('#two'));
    page.fire(page.query('#two'), 'load');
    assert.equal(callback.mock.callCount(), 1);
  });

  test('all runs once, after both the document and its styles, in either order', async (t) => {
    const { page, ready } = await loadReady(t, TWO_SHEETS, { loaded: ['one'] });
    const stylesLast = t.mock.fn();
    ready.all(stylesLast);
    page.tick(1);
    assert.equal(stylesLast.mock.callCount(), 0);
    loadStylesheet(page, page.query('#two'));
    assert.equal(stylesLast.mock.callCount(), 1);

    const documentLast = t.mock.fn();
    ready.all(documentLast);
    loadStylesheet(page, page.query('#two'));
    assert.equal(documentLast.mock.callCount(), 0);
    page.tick(1);
    assert.equal(documentLast.mock.callCount(), 1);
  });
});

describe('in view', () => {
  type InView = (element: Element, callback: (target: Element, visible: boolean) => void) => void;

  test('reports each change to the callback and as an event', async (t) => {
    let report: (isIntersecting: boolean) => void = () => {};
    const page = await loadPage(t, {
      script: '_modules/in-view.ts',
      body: '<p></p>',
      setup: (window) => {
        /** Observer the test triggers by hand. */
        class IntersectionObserverStub {
          observe: (target: Element) => void;

          constructor(callback: (entries: unknown[]) => void) {
            this.observe = (target) => {
              report = (isIntersecting) => callback([{ target, isIntersecting }]);
            };
          }
        }
        Object.assign(window, { IntersectionObserver: IntersectionObserverStub });
      },
    });
    const seen: unknown[] = [];
    const paragraph = page.query('p');
    ['in-view', 'out-of-view'].forEach((type) => paragraph.addEventListener(type, () => seen.push(type)));
    (page.exports as InView)(paragraph, (_target, visible) => seen.push(visible));

    assert.deepEqual(seen, []);
    report(true);
    report(false);
    assert.deepEqual(seen, [true, 'in-view', false, 'out-of-view']);
  });

  test('treats everything as visible in browsers without an observer', async (t) => {
    const page = await loadPage(t, { script: '_modules/in-view.ts', body: '<p></p>' });
    const seen: unknown[] = [];
    const paragraph = page.query('p');
    paragraph.addEventListener('in-view', () => seen.push('in-view'));
    (page.exports as InView)(paragraph, (target, visible) => seen.push(target === paragraph, visible));
    assert.deepEqual(seen, [true, true, 'in-view']);
  });
});

describe('small browser modules', () => {
  test('dark mode follows the system preference', async (t) => {
    const dark = await loadPage(t, {
      script: '_modules/dark-mode.ts',
      matchingMedia: ['(prefers-color-scheme: dark)'],
    });
    assert.deepEqual(dark.exports, { isDarkMode: true });
  });

  test('dark mode is off without that preference', async (t) => {
    const light = await loadPage(t, { script: '_modules/dark-mode.ts' });
    assert.deepEqual(light.exports, { isDarkMode: false });
  });

  const queries: Array<[string, boolean]> = [
    ['?disable-animations', true],
    ['?disable-animations=1&a=b', true],
    ['?a=b', false]
  ];
  queries.forEach(([search, disabled]) => {
    test(`animations disabled is ${disabled} for ${search}`, async (t) => {
      const page = await loadPage(t, { script: '_modules/no-animations.ts', url: `http://localhost/${search}` });
      const noAnimations = page.exports as { areAnimationsDisabled: boolean; initBodyClass: () => void };
      noAnimations.initBodyClass();
      assert.equal(noAnimations.areAnimationsDisabled, disabled);
      assert.equal(page.document.body.classList.contains('no-animations'), disabled);
    });
  });
});
