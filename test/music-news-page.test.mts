import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage, LoadPageOptions } from './helpers/browser-page.mts';

const require = createRequire(import.meta.url);
const Module = require('node:module');
// Browserify turns imported stylesheets into strings; Node needs a stand-in.
Module._extensions['.scss'] = (mod: { exports: string }) => { mod.exports = ''; };

const FRAME_MS = 100;
const SEGMENT_WIDTH = 500;
// jsdom windows are 1024px wide, and the marquee keeps four widths of names ahead.
const LOOKAHEAD = 1024 * 4;
const SEGMENTS = Math.ceil(LOOKAHEAD / SEGMENT_WIDTH);
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

interface MarqueeStubs {
  /** Rendered width of one segment. Change it to simulate a new layout. */
  segmentWidth: number;
  /** Calls the page's resize observer. */
  notifyResize: () => void;
  observersConnected: number;
}

interface MusicNewsPage {
  page: BrowserPage;
  layout: MarqueeStubs;
}

interface MusicNewsOptions extends Partial<LoadPageOptions> {
  bands?: string[];
  archivedBands?: string[];
  segmentWidth?: number;
}

/**
 * Builds a feed that searched for the given bands.
 */
function feed(bands: string[], generatedAt: string): Record<string, unknown> {
  return {
    generated_at: generatedAt,
    bands_list: bands,
    articles: [{
      title: `News of ${generatedAt}`,
      link: `https://example.com/${generatedAt}`,
      published: generatedAt,
      matched_bands: ['Thrice'],
    }],
  };
}

/**
 * Loads the music news page with canned feeds and a fake layout, and waits for the first feed.
 */
async function loadMusicNews(t: TestContext, options: MusicNewsOptions = {}): Promise<MusicNewsPage> {
  const { bands = ['A', 'B', 'C', 'D'], archivedBands = bands, segmentWidth = SEGMENT_WIDTH, ...rest } = options;
  const responses: Record<string, unknown> = {
    '/band-news/articles.json': feed(bands, '2026-02-02T00:00:00Z'),
    '/band-news/catalog.json': {
      history: [{
        date: '2026-02-01',
        path: 'history/2026-02-01-articles.json',
        generated_at: '2026-02-01T00:00:00Z',
        article_count: 1,
      }],
    },
    '/band-news/history/2026-02-01-articles.json': feed(archivedBands, '2026-02-01T00:00:00Z'),
  };
  const layout: MarqueeStubs = { segmentWidth, notifyResize: () => {}, observersConnected: 0 };

  const page = await loadPage(t, {
    goldenPath: '/music/music-news/',
    script: 'posts/music-news.ts',
    ...rest,
    setup: (window) => {
      /** Observer the test triggers by hand. */
      class ResizeObserverStub {
        constructor(callback: () => void) {
          layout.notifyResize = callback;
        }

        /** Counts live observers. */
        observe(): void {
          layout.observersConnected += 1;
        }

        /** Counts live observers. */
        disconnect(): void {
          layout.observersConnected -= 1;
        }
      }
      Object.assign(window, {
        ResizeObserver: ResizeObserverStub,
        fetch: (url: string) => Promise.resolve({
          ok: url in responses,
          status: 404,
          json: () => Promise.resolve(responses[url]),
        }),
      });
      Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
      window.Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
        let width = 0;
        if (this.classList.contains('music-news-marquee-segment')) width = layout.segmentWidth;
        return { width } as DOMRect;
      };
      rest.setup?.(window);
    },
  });
  await page.flush();
  return { page, layout };
}

/**
 * Returns the marquee's scrolling tracks.
 */
function tracks(page: BrowserPage): HTMLElement[] {
  return [...page.document.querySelectorAll<HTMLElement>('.music-news-marquee-track')];
}

/**
 * Returns how far each row has scrolled left, in pixels.
 */
function offsets(page: BrowserPage): number[] {
  return tracks(page).map((track) => {
    const match = track.style.transform.match(/translate3d\((-?[\d.e-]+)px/);
    assert.ok(match, 'the row has a position');
    return -Number(match[1]);
  });
}

/**
 * Asserts that two pixel values match, ignoring rounding.
 */
function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} should be about ${expected}`);
}

/**
 * Asserts that screen readers can reach the first copy of each row and no other.
 */
function assertOnlyFirstCopyExposed(page: BrowserPage): void {
  tracks(page).forEach((track) => {
    const exposed = track.querySelectorAll('.music-news-marquee-segment:not([aria-hidden])');
    assert.equal(exposed.length, 1);
    assert.equal(exposed[0], track.firstElementChild);
  });
}

/**
 * Runs the measuring frame and the first, motionless animation frame.
 */
function startMarquee(page: BrowserPage): void {
  page.runFrames(2, FRAME_MS);
}

/**
 * Scrolls a wheel over the marquee.
 */
function wheel(page: BrowserPage, properties: Record<string, unknown>): Event {
  return page.fire(page.query('#music-news-bands-marquee'), 'wheel', {
    deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ...properties,
  });
}

describe('music news page', () => {
  test('lists the feed and deals the searched artists into three rows', async (t) => {
    const { page } = await loadMusicNews(t, { bands: ['A', 'B', 'C', 'D & <E>'] });
    const rows = tracks(page).map((track) => {
      const names = track.firstElementChild?.querySelectorAll('.band-tag') ?? [];
      return [...names].map((tag) => tag.textContent);
    });

    assert.equal(page.document.querySelectorAll('#music-news-list [role=listitem]').length, 1);
    assert.equal(page.query('#music-news-bands-queried-wrap').hidden, false);
    assert.deepEqual(rows, [['A', 'D & <E>'], ['B'], ['C']]);
  });

  test('screen readers get one copy of each row at first', async (t) => {
    const { page } = await loadMusicNews(t);
    assertOnlyFirstCopyExposed(page);
  });

  test('screen readers still get only the first copy after copies are added', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    tracks(page).forEach((track) => assert.equal(track.childElementCount, SEGMENTS));
    assertOnlyFirstCopyExposed(page);
  });

  test('screen readers get the new first copy when scrolling changes which one that is', async (t) => {
    const { page } = await loadMusicNews(t, { random: () => 0 });
    startMarquee(page);
    const originals = tracks(page).map((track) => track.firstElementChild);
    wheel(page, { deltaX: -90000 });
    page.runFrames(1, FRAME_MS);
    tracks(page).forEach((track, row) => assert.notEqual(track.firstElementChild, originals[row], 'a copy was added'));
    assertOnlyFirstCopyExposed(page);

    for (let frame = 0; frame < 60; frame += 1) {
      wheel(page, { deltaX: 90000 });
      page.runFrames(1, FRAME_MS);
    }
    originals.forEach((segment) => assert.equal(segment?.isConnected, false, 'the original scrolled off'));
    assertOnlyFirstCopyExposed(page);
  });

  test('fills four viewports of names, then scrolls lower rows faster', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    tracks(page).forEach((track) => assert.equal(track.childElementCount, SEGMENTS));
    const before = offsets(page);

    page.runFrames(1, FRAME_MS);
    const moved = offsets(page).map((offset, row) => offset - before[row]);
    assertClose(moved[0], 1.4);
    assertClose(moved[1], 2.3);
    assertClose(moved[2], 3.2);
  });

  test('caps the step after a long pause so rows do not jump', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    const [before] = offsets(page);
    page.runFrames(1, 60000);
    assertClose(offsets(page)[0] - before, 1.4);
  });

  test('a sideways wheel boosts the rows and the boost decays', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    const [before] = offsets(page);
    const event = wheel(page, { deltaX: 100 });
    page.runFrames(1, FRAME_MS);
    const [boosted] = offsets(page);

    assert.ok(event.defaultPrevented);
    // 100px of wheel adds 12px/s, which decays by e^-1.8 per second.
    assertClose(boosted - before, (14 + 12 * Math.exp(-0.18)) * 0.1);
    page.runFrames(40, FRAME_MS);
    const [settled] = offsets(page);
    page.runFrames(1, FRAME_MS);
    assertClose(offsets(page)[0] - settled, 1.4);
  });

  test('shift turns a vertical wheel sideways, and line and page units count for more', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    const wheels: Array<[Record<string, unknown>, number]> = [
      [{ deltaY: 50, shiftKey: true }, 6],
      [{ deltaX: 5, deltaMode: 1 }, 9.6],
      [{ deltaX: 1, deltaMode: 2 }, 96],
      [{ deltaX: 90000 }, 220]
    ];
    wheels.forEach(([properties, boost]) => {
      const [before] = offsets(page);
      assert.ok(wheel(page, properties).defaultPrevented);
      page.runFrames(1, FRAME_MS);
      assertClose(offsets(page)[0] - before, (14 + boost * Math.exp(-0.18)) * 0.1);
      // Let the boost die down before the next wheel.
      page.runFrames(40, FRAME_MS);
    });
  });

  test('leaves vertical scrolling to the page', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    const [before] = offsets(page);
    assert.equal(wheel(page, { deltaX: 3, deltaY: 80 }).defaultPrevented, false);
    page.runFrames(1, FRAME_MS);
    assertClose(offsets(page)[0] - before, 1.4);
  });

  test('scrolling backward past the start adds a copy in front', async (t) => {
    const { page } = await loadMusicNews(t, { random: () => 0 });
    startMarquee(page);
    const [before] = offsets(page);
    wheel(page, { deltaX: -90000 });
    page.runFrames(1, FRAME_MS);

    const moved = (14 - 220 * Math.exp(-0.18)) * 0.1;
    assertClose(offsets(page)[0], before + moved + SEGMENT_WIDTH);
  });

  test('drops copies that scrolled off so the row stays bounded', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    const [firstCopy] = tracks(page).map((track) => track.firstElementChild);
    for (let frame = 0; frame < 60; frame += 1) {
      wheel(page, { deltaX: 90000 });
      page.runFrames(1, FRAME_MS);
    }

    assert.equal(firstCopy?.isConnected, false);
    offsets(page).forEach((offset) => assert.ok(offset >= 0 && offset < SEGMENT_WIDTH));
    tracks(page).forEach((track) => assert.ok(track.childElementCount <= SEGMENTS + 1));
  });

  test('waits for layout before moving, then starts at a random offset', async (t) => {
    const { page, layout } = await loadMusicNews(t, { segmentWidth: 0, random: () => 0.5 });
    startMarquee(page);
    tracks(page).forEach((track) => assert.equal(track.style.transform, ''));

    layout.segmentWidth = SEGMENT_WIDTH;
    page.runFrames(1, FRAME_MS);
    assertClose(offsets(page)[0], 250 + 1.4);
  });

  test('starts each row at its own random offset when the layout is ready at once', async (t) => {
    const draws = [0.2, 0.5, 0.8];
    const { page } = await loadMusicNews(t, { random: () => draws.shift() ?? 0 });
    startMarquee(page);
    const [first, second, third] = offsets(page);
    assertClose(first, 100);
    assertClose(second, 250);
    assertClose(third, 400);
  });

  test('resizing keeps each row where it is', async (t) => {
    const { page, layout } = await loadMusicNews(t);
    startMarquee(page);
    const before = offsets(page);
    layout.segmentWidth = SEGMENT_WIDTH + 100;
    layout.notifyResize();
    page.fire(page.window, 'resize');
    page.tick(150);
    page.runFrames(1, 0);
    // The rows only scroll on: one frame counts the 150ms wait as at most 100ms.
    [1.4, 2.3, 3.2].forEach((step, row) => assertClose(offsets(page)[row], before[row] + step));
  });

  test('refills the rows when names get narrower', async (t) => {
    const { page, layout } = await loadMusicNews(t, { random: () => 0 });
    startMarquee(page);
    layout.segmentWidth = 256;
    layout.notifyResize();
    tracks(page).forEach((track) => assert.equal(track.childElementCount, LOOKAHEAD / 256));
  });

  test('waits for window resizing to settle before measuring again', async (t) => {
    const { page, layout } = await loadMusicNews(t, { random: () => 0 });
    startMarquee(page);
    layout.segmentWidth = 256;
    page.fire(page.window, 'resize');
    page.tick(149);
    assert.equal(tracks(page)[0].childElementCount, SEGMENTS);
    page.tick(1);
    assert.equal(tracks(page)[0].childElementCount, LOOKAHEAD / 256);
  });

  test('an older feed with other artists replaces the running marquee', async (t) => {
    const { page, layout } = await loadMusicNews(t, { archivedBands: ['Z'] });
    startMarquee(page);
    const [oldTrack] = tracks(page);
    page.query('#music-news-history-prev').click();
    await page.flush();

    assert.equal(oldTrack.isConnected, false);
    assert.deepEqual(tracks(page).map((track) => track.querySelector('.band-tag')?.textContent), ['Z', 'Z', 'Z']);
    assert.equal(layout.observersConnected, 1);
    startMarquee(page);
    assert.equal(page.pendingFrames(), 1, 'only the new marquee is animating');
  });

  test('an older feed with the same artists keeps the marquee running', async (t) => {
    const { page } = await loadMusicNews(t);
    startMarquee(page);
    const [track] = tracks(page);
    page.query('#music-news-history-prev').click();
    await page.flush();
    assert.equal(tracks(page)[0], track);
  });

  test('hides the marquee and stops it when a feed searched no artists', async (t) => {
    const { page, layout } = await loadMusicNews(t, { archivedBands: [] });
    startMarquee(page);
    page.query('#music-news-history-prev').click();
    await page.flush();
    assert.equal(page.query('#music-news-bands-queried-wrap').hidden, true);
    assert.equal(page.pendingFrames(), 0);
    assert.equal(layout.observersConnected, 0);
  });

  test('stops a marquee that has not drawn its first frame', async (t) => {
    const { page } = await loadMusicNews(t, { archivedBands: [] });
    assert.equal(page.pendingFrames(), 1, 'the first frame is still waiting');
    page.query('#music-news-history-prev').click();
    await page.flush();
    assert.equal(page.query('#music-news-bands-queried-wrap').hidden, true);
    assert.equal(page.pendingFrames(), 0);
    page.runFrames(3, FRAME_MS);
    assert.equal(page.pendingFrames(), 0);
  });

  test('starts one new marquee after stopping one early', async (t) => {
    const { page } = await loadMusicNews(t, { archivedBands: [] });
    page.query('#music-news-history-prev').click();
    await page.flush();
    page.query('#music-news-history-next').click();
    await page.flush();
    assert.equal(page.query('#music-news-bands-queried-wrap').hidden, false);
    startMarquee(page);
    assert.equal(page.pendingFrames(), 1, 'only one loop is running');

    const [before] = offsets(page);
    page.runFrames(1, FRAME_MS);
    assertClose(offsets(page)[0] - before, 1.4);
  });

  test('reduced motion shows still rows, repeating names to fill all three', async (t) => {
    const { page } = await loadMusicNews(t, { bands: ['A', 'B'], matchingMedia: [REDUCED_MOTION] });
    const rows = [...page.document.querySelectorAll('.music-news-marquee-row--static')];
    assert.deepEqual(rows.map((row) => row.textContent), ['A', 'B', 'A']);
    assert.equal(tracks(page).length, 0);
    assert.equal(page.pendingFrames(), 0);
  });

  test('skips the marquee when the page has no place for it', async (t) => {
    const { page } = await loadMusicNews(t, {
      setup: (window) => window.document.getElementById('music-news-bands-marquee')?.remove(),
    });
    assert.equal(page.pendingFrames(), 0);
    assert.equal(page.document.querySelectorAll('#music-news-list [role=listitem]').length, 1);
  });
});
