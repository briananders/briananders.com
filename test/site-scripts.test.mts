import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { DOMWindow } from 'jsdom';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';
import { installXhr } from './helpers/recording-xhr.mts';
import type { RecordedRequest } from './helpers/recording-xhr.mts';

const require = createRequire(import.meta.url);
const Module = require('node:module');
// Browserify turns imported stylesheets into strings; Node needs a stand-in.
Module._extensions['.scss'] = (mod: { exports: string }) => { mod.exports = ''; };

describe('site-wide script', () => {
  /**
   * Loads a page that has a form, with the analytics data layer the site's markup defines.
   */
  async function loadSite(
    t: TestContext,
    setup: (window: DOMWindow) => void = () => {},
    search = '',
  ): Promise<{ page: BrowserPage; navEvents: () => unknown[] }> {
    const dataLayer: Array<Record<string, unknown>> = [];
    const page = await loadPage(t, {
      goldenPath: '/posts/browser-and-device-diagnostics/',
      script: 'all.ts',
      url: `http://localhost/posts/browser-and-device-diagnostics/${search}`,
      setup: (window) => {
        Object.assign(window, { dataLayer });
        setup(window);
      },
    });
    return {
      page,
      navEvents: () => dataLayer.filter((event) => event.gaCategory === 'nav').map((event) => event.gaAction),
    };
  }

  test('the menu button opens the tray, then slides it in', async (t) => {
    const { page, navEvents } = await loadSite(t);
    const tray = page.query('#nav-tray');
    page.query('#activate-menu').click();
    assert.equal(page.query('#activate-menu').getAttribute('aria-expanded'), 'true');
    assert.equal(tray.getAttribute('aria-hidden'), 'false');
    assert.ok(page.query('#nav-overlay').classList.contains('visible'));
    assert.equal(tray.classList.contains('slide-in'), false);
    page.tick(100);
    assert.ok(tray.classList.contains('slide-in'));
    assert.deepEqual(navEvents(), ['menu open']);
  });

  const closers: Array<[string, (page: BrowserPage) => void]> = [
    ['the menu button', (page) => page.query('#activate-menu').click()],
    ['the overlay', (page) => page.query('#nav-overlay').click()],
    ['Escape', (page) => page.fire(page.document, 'keydown', { key: 'Escape' })]
  ];
  closers.forEach(([name, close]) => {
    test(`${name} closes an open menu, hiding it after it slides out`, async (t) => {
      const { page, navEvents } = await loadSite(t);
      const tray = page.query('#nav-tray');
      page.query('#activate-menu').click();
      page.tick(100);
      close(page);
      assert.equal(tray.classList.contains('slide-in'), false);
      assert.equal(page.query('#nav-overlay').classList.contains('visible'), false);
      assert.equal(tray.getAttribute('aria-hidden'), 'false', 'still sliding out');
      page.tick(300);
      assert.equal(tray.getAttribute('aria-hidden'), 'true');
      assert.equal(page.query('#activate-menu').getAttribute('aria-expanded'), 'false');
      assert.deepEqual(navEvents(), ['menu open', 'menu close']);
    });
  });

  test('Escape records a close only when the menu is open', async (t) => {
    const { page, navEvents } = await loadSite(t);
    page.fire(page.document, 'keydown', { key: 'Escape' });
    page.tick(300);
    assert.deepEqual(navEvents(), [], 'the menu was never opened');

    page.query('#activate-menu').click();
    page.tick(100);
    page.fire(page.document, 'keydown', { key: 'Escape' });
    page.tick(100);
    page.fire(page.document, 'keydown', { key: 'Escape' });
    assert.deepEqual(navEvents(), ['menu open', 'menu close'], 'the menu was already sliding out');
  });

  test('other keys leave the menu open', async (t) => {
    const { page } = await loadSite(t);
    page.query('#activate-menu').click();
    page.fire(page.document, 'keydown', { key: 'a' });
    page.tick(300);
    assert.equal(page.query('#activate-menu').getAttribute('aria-expanded'), 'true');
  });

  test('skip navigation shows on focus and jumps to the first control in the content', async (t) => {
    const { page } = await loadSite(t);
    const container = page.query('#skip-nav');
    const button = page.query('#skip-nav button');
    button.focus();
    assert.equal(container.dataset.state, 'active');
    button.click();
    assert.equal(page.document.activeElement, page.query('main input'));
    assert.equal(container.dataset.state, 'inactive');
  });

  test('Enter does not submit forms, but typing still works', async (t) => {
    const { page } = await loadSite(t);
    const input = page.query('form input');
    assert.equal(page.fire(input, 'keydown', { key: 'Enter' }).defaultPrevented, true);
    assert.equal(page.fire(input, 'keydown', { key: 'a' }).defaultPrevented, false);
  });

  test('flags touch support on the root element', async (t) => {
    const { page } = await loadSite(t, (window) => {
      Object.defineProperty(window.document.documentElement, 'ontouchstart', { value: null });
    });
    assert.ok(page.document.documentElement.classList.contains('touch-events'));
  });

  test('flags a lack of touch support on the root element', async (t) => {
    const { page } = await loadSite(t, (window) => {
      Reflect.deleteProperty(window.HTMLElement.prototype, 'ontouchstart');
    });
    assert.ok(page.document.documentElement.classList.contains('no-touch-events'));
  });

  test('marks the body when animations are disabled in the URL', async (t) => {
    const { page } = await loadSite(t, () => {}, '?disable-animations');
    assert.ok(page.document.body.classList.contains('no-animations'));
  });

  test('works on a page without navigation', async (t) => {
    const { page, navEvents } = await loadSite(t, (window) => {
      window.document.getElementById('nav-tray')?.remove();
      window.document.getElementById('skip-nav')?.remove();
    });
    page.query('#activate-menu').click();
    assert.equal(page.query('#activate-menu').getAttribute('aria-expanded'), 'false');
    assert.deepEqual(navEvents(), []);
  });
});

describe('homepage albums', () => {
  /**
   * Loads the homepage with every request recorded.
   */
  async function loadHomepage(t: TestContext): Promise<{ page: BrowserPage; request: RecordedRequest }> {
    let requests: RecordedRequest[] = [];
    const page = await loadPage(t, {
      goldenPath: '/',
      script: 'homepage.ts',
      setup: (window) => {
        requests = installXhr(window);
      },
    });
    assert.equal(requests.length, 1);
    return { page, request: requests[0] };
  }

  /**
   * Returns an attribute of every album on screen.
   */
  function attributes(page: BrowserPage, name: string): Array<string | null> {
    return [...page.document.querySelectorAll('album-listing')].map((album) => album.getAttribute(name));
  }

  test('replaces the placeholders with the top four albums of the last 30 days', async (t) => {
    const { page, request } = await loadHomepage(t);
    assert.equal(request.url, '/last-fm-history/reports/rolling_last-30-days.json');
    request.respond(200, {
      albums: [
        { artist: 'Thrice', album: 'Vheissu', count: 40, albumImage: 'abc' },
        null,
        { artist: 'Brand New', album: 'Deja', count: 20 },
        {},
        { artist: 'Four', album: 'Fourth', count: 5 },
        { artist: 'Five', album: 'Fifth', count: 1 }
      ],
    });

    assert.equal(page.document.querySelectorAll('.last-fm-module .item').length, 0);
    assert.deepEqual(attributes(page, 'name'), ['Vheissu', 'Deja', '', 'Fourth']);
    assert.deepEqual(attributes(page, 'artist'), ['Thrice', 'Brand New', '', 'Four']);
    assert.deepEqual(attributes(page, 'count'), ['40', '20', '0', '5']);
    assert.deepEqual(attributes(page, 'max'), ['40', '40', '40', '40']);
    assert.deepEqual(attributes(page, 'img').slice(0, 2), [
      '/last-fm-history/images/abc',
      '/images/posts/last-fm/default'
    ]);
  });

  test('shows no albums when the report has none', async (t) => {
    const { page, request } = await loadHomepage(t);
    request.respond(200, {});
    assert.equal(page.query('.last-fm-module').childElementCount, 0);
  });
});

describe('Last.fm item reports', () => {
  interface ItemApi {
    init: (options: Record<string, unknown>) => void;
  }

  const PERIODS = ['7day', '30day', '12month', 'unknown'];
  const BODY = `<select name="period">${PERIODS.map((period) => `<option>${period}</option>`).join('')}</select>
    <div id="first">Loading</div><div id="second">Loading</div>`;

  /**
   * Loads the module and starts one report list per selector.
   */
  async function loadReports(
    t: TestContext,
    scopes: string[],
    count?: number,
  ): Promise<{ page: BrowserPage; requests: RecordedRequest[] }> {
    let requests: RecordedRequest[] = [];
    const page = await loadPage(t, {
      script: '_modules/last-fm/item-api.ts',
      body: BODY,
      setup: (window) => {
        requests = installXhr(window);
      },
    });
    scopes.forEach((scope) => (page.exports as ItemApi).init({
      scope,
      count,
      customSerialize: (data: { plays: number[] }) => data.plays.map((playcount) => ({ playcount })),
      renderItems: (items: Array<{ playcount: number; max: number }>, container: HTMLElement) => {
        container.textContent = items.map(({ playcount, max }) => `${playcount}/${max}`).join(' ');
      },
    }));
    return { page, requests };
  }

  test('lists on the same period share one request', async (t) => {
    const { page, requests } = await loadReports(t, ['#first', '#second']);
    assert.deepEqual(requests.map(({ url }) => url), ['/last-fm-history/reports/rolling_last-7-days.json']);
    requests[0].respond(200, { plays: [2, 9, 4, 1, 7] });
    assert.equal(page.query('#first').textContent, '2/9 9/9 4/9 1/9', 'four items, scaled to the busiest');
    assert.equal(page.query('#second').textContent, '2/9 9/9 4/9 1/9');
  });

  test('changing the period loads its report, and going back reuses the first', async (t) => {
    const { page, requests } = await loadReports(t, ['#first'], 1);
    requests[0].respond(200, { plays: [1] });
    page.setValue('select', '12month');
    assert.equal(requests[1].url, '/last-fm-history/reports/rolling_last-12-months.json');
    requests[1].respond(200, { plays: [50, 3] });
    assert.equal(page.query('#first').textContent, '50/50');

    page.setValue('select', '7day');
    assert.equal(page.query('#first').textContent, '1/1');
    assert.equal(requests.length, 2);
  });

  test('an unknown period falls back to the last 30 days', async (t) => {
    const { page, requests } = await loadReports(t, ['#first']);
    page.setValue('select', 'unknown');
    assert.equal(requests[1].url, '/last-fm-history/reports/rolling_last-30-days.json');
  });

  test('a malformed report is logged and can be requested again', async (t) => {
    const { page, requests } = await loadReports(t, ['#first']);
    const error = t.mock.method(console, 'error', () => {});
    requests[0].respond(200, '<html>');
    assert.equal(error.mock.callCount(), 1);
    assert.equal(page.query('#first').textContent, 'Loading');

    page.setValue('select', '7day');
    requests[1].respond(200, { plays: [3] });
    assert.equal(page.query('#first').textContent, '3/3');
  });

  test('failed requests keep the placeholder', async (t) => {
    const { page, requests } = await loadReports(t, ['#first']);
    requests[0].respond(500, 'Server error');
    page.setValue('select', '30day');
    requests[1].fail();
    assert.equal(page.query('#first').textContent, 'Loading');
  });

  const failures: Array<[string, (request: RecordedRequest) => void]> = [
    ['an HTTP error', (request) => request.respond(500, 'Server error')],
    ['a network error', (request) => request.fail()],
    ['a canceled request', (request) => request.abort()]
  ];
  failures.forEach(([name, failRequest]) => {
    test(`choosing a period again after ${name} sends one new request for every list`, async (t) => {
      const { page, requests } = await loadReports(t, ['#first', '#second']);
      failRequest(requests[0]);
      page.setValue('select', '7day');
      assert.equal(requests.length, 2);
      assert.equal(requests[1].url, requests[0].url);
      requests[1].respond(200, { plays: [3] });
      assert.equal(page.query('#first').textContent, '3/3');
      assert.equal(page.query('#second').textContent, '3/3');
    });
  });

  test('requests nothing when the page has no list', async (t) => {
    const { requests } = await loadReports(t, ['#missing']);
    assert.equal(requests.length, 0);
  });
});
