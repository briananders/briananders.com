import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const require = createRequire(import.meta.url);
const Module = require('node:module');
// Browserify turns imported stylesheets into strings; Node needs a stand-in.
Module._extensions['.scss'] = (mod: { exports: string }) => { mod.exports = ''; };

describe('polar clock', () => {
  /**
   * Loads the clock at a local date and time and lets it update once.
   */
  async function clockAt(t: Parameters<typeof loadPage>[0], date: Date): Promise<BrowserPage> {
    const page = await loadPage(t, {
      goldenPath: '/posts/polar-clock/',
      script: 'posts/polar-clock.ts',
      // The clock moves before the script schedules its interval.
      setup: () => t.mock.timers.setTime(date.getTime()),
    });
    page.tick(200);
    return page;
  }

  /**
   * Returns how much of a ring is drawn, from 0 to 1. jsdom rounds the lengths, so this rounds too.
   */
  function progress(page: BrowserPage, id: string): number {
    const { strokeDasharray, strokeDashoffset } = page.query(`#${id}`).style;
    return Number((1 - Number(strokeDashoffset) / Number(strokeDasharray)).toFixed(4));
  }

  test('rings start empty with a dash as long as their circumference', async (t) => {
    const page = await loadPage(t, { goldenPath: '/posts/polar-clock/', script: 'posts/polar-clock.ts' });
    assert.ok(Math.abs(Number(page.query('#seconds').style.strokeDasharray) - 2 * Math.PI * 65) < 0.001);
    assert.equal(progress(page, 'seconds'), 0);
  });

  test('shows each time unit as zero-padded text and a share of its ring', async (t) => {
    const page = await clockAt(t, new Date(2024, 1, 7, 6, 45, 3));
    assert.equal(page.query('.display-time').textContent?.trim(), '02/07/2024 06:45:03');
    assert.equal(progress(page, 'seconds'), 0.05);
    assert.equal(progress(page, 'minutes'), 0.75);
    assert.equal(progress(page, 'hours'), 0.25);
    assert.equal(progress(page, 'days'), Number((7 / 29).toFixed(4)), '2024 is a leap year');
    assert.equal(progress(page, 'months'), Number((2 / 12).toFixed(4)));
    assert.equal(progress(page, 'years'), 0.2024);
  });

  test('keeps ticking', async (t) => {
    const page = await clockAt(t, new Date(2023, 11, 31, 23, 59, 59));
    page.tick(1000);
    assert.equal(page.query('.display-time').textContent?.trim(), '01/01/2024 00:00:00');
  });

  test('reports a missing ring by name', async (t) => {
    await assert.rejects(loadPage(t, { script: 'posts/polar-clock.ts' }), /Missing polar clock element: years/);
  });
});

describe('browser and device diagnostics', () => {
  const PARTS = ['hash', 'host', 'hostname', 'href', 'origin', 'pathname', 'port', 'protocol', 'search'];

  /**
   * Returns the URL breakdown on screen, keyed by part.
   */
  function breakdown(page: BrowserPage): Record<string, string> {
    return Object.fromEntries(PARTS.map((part) => [part, page.query(`#${part}`).innerText]));
  }

  /**
   * Types a URL into the test box.
   */
  function type(page: BrowserPage, value: string): void {
    const input = page.query<HTMLInputElement>('#url');
    input.value = value;
    page.fire(input, 'keyup');
  }

  const diagnostics = {
    goldenPath: '/posts/browser-and-device-diagnostics/',
    script: 'posts/browser-and-device-diagnostics.ts',
  };

  test('describes the browser and the current URL', async (t) => {
    const page = await loadPage(t, { ...diagnostics, url: 'http://localhost:3000/tools/?a=1#top' });
    assert.equal(page.query('#userAgent').innerText, page.window.navigator.userAgent);
    assert.equal(page.query('#devicePixelRatio').innerText, '1');
    assert.equal(page.query<HTMLInputElement>('#url').value, 'http://localhost:3000/tools/?a=1#top');
    assert.deepEqual(breakdown(page), {
      hash: '#top',
      host: 'localhost:3000',
      hostname: 'localhost',
      href: 'http://localhost:3000/tools/?a=1#top',
      origin: 'http://localhost:3000',
      pathname: '/tools/',
      port: '3000',
      protocol: 'http:',
      search: '?a=1',
    });
  });

  test('breaks down a typed URL and keeps the last valid one while typing', async (t) => {
    const page = await loadPage(t, diagnostics);
    type(page, 'https://example.com:8080/path');
    assert.equal(page.query('#host').innerText, 'example.com:8080');

    type(page, 'nonsense');
    assert.ok(page.query('#error').classList.contains('visible'));
    assert.equal(page.query('#host').innerText, 'example.com:8080');

    type(page, 'ftp://files.example.com/');
    assert.equal(page.query('#error').classList.contains('visible'), false);
    assert.equal(page.query('#protocol').innerText, 'ftp:');
  });

  test('clearing an invalid URL removes the error and shows the current URL', async (t) => {
    const page = await loadPage(t, diagnostics);
    type(page, 'https://example.com/');
    type(page, 'nonsense');
    assert.ok(page.query('#error').classList.contains('visible'));

    type(page, '');
    assert.equal(page.query('#error').classList.contains('visible'), false);
    assert.equal(page.query('#host').innerText, 'localhost');
  });

  test('tracks the visual viewport as it resizes', async (t) => {
    const page = await loadPage(t, {
      ...diagnostics,
      setup: (window) => {
        Object.assign(window, {
          visualViewport: Object.assign(new window.EventTarget(), { width: 800, height: 600, scale: 1 }),
        });
      },
    });
    assert.equal(page.query('#width').innerText, '800');
    const viewport = page.window.visualViewport;
    assert.ok(viewport);
    Object.assign(viewport, { width: 400, height: 300, scale: 2 });
    page.fire(viewport, 'resize');
    assert.deepEqual(
      ['width', 'height', 'scale'].map((id) => page.query(`#${id}`).innerText),
      ['400', '300', '2'],
    );
  });
});

describe('coin flip', () => {
  const coinFlip = { goldenPath: '/posts/coin-flip/', script: 'posts/coin-flip.ts' };

  /**
   * Returns the heads, tails and total counts on screen.
   */
  function counts(page: BrowserPage): Array<string | null> {
    return ['heads', 'tails', 'total'].map((name) => page.query(`#${name}-count`).textContent);
  }

  /**
   * Flips the coin and finishes its animation.
   */
  function flip(page: BrowserPage): void {
    page.query('#flip-button').click();
    page.fire(page.query('#coin'), 'animationend');
  }

  test('ignores clicks until the flip lands, then counts it', async (t) => {
    const page = await loadPage(t, { ...coinFlip, random: () => 0.9 });
    const button = page.query<HTMLButtonElement>('#flip-button');
    button.click();
    assert.equal(button.disabled, true);
    assert.equal(page.query('#result').textContent, 'Flipping...');
    assert.deepEqual(counts(page), ['0', '0', '0']);
    page.fire(button, 'click');

    page.fire(page.query('#coin'), 'animationend');
    assert.equal(button.disabled, false);
    assert.equal(page.query('#result').textContent, '🎉 HEADS!');
    assert.deepEqual(counts(page), ['1', '0', '1']);
  });

  test('animates from the face that is up to the one it lands on', async (t) => {
    const draws = [0.1, 0.1, 0.9];
    const page = await loadPage(t, { ...coinFlip, random: () => draws.shift() ?? 0 });
    const coin = page.query('#coin');
    const steps: Array<[string, string, string]> = [
      ['flip-change', '0deg', 'rotateX(180deg)'],
      ['flip-same', '180deg', 'rotateX(180deg)'],
      ['flip-change', '180deg', 'rotateX(0deg)']
    ];
    steps.forEach(([animation, start, landed]) => {
      page.query('#flip-button').click();
      assert.ok(coin.classList.contains(animation));
      assert.equal(coin.style.getPropertyValue('--coin-start'), start);
      page.fire(coin, 'animationend');
      assert.equal(coin.classList.contains(animation), false);
      assert.equal(coin.style.transform, landed);
    });
    assert.deepEqual(counts(page), ['1', '2', '3']);
    assert.ok(page.query('#result').classList.contains('heads-result'));
    assert.equal(page.query('#result').classList.contains('tails-result'), false);
  });

  test('reset clears the counts and cancels a flip in the air', async (t) => {
    const page = await loadPage(t, { ...coinFlip, random: () => 0.1 });
    flip(page);
    page.query('#flip-button').click();
    page.query('#reset-button').click();
    page.fire(page.query('#coin'), 'animationend');

    assert.deepEqual(counts(page), ['0', '0', '0']);
    assert.equal(page.query<HTMLButtonElement>('#flip-button').disabled, false);
    assert.equal(page.query('#coin').style.transform, 'rotateX(0deg)');
    assert.match(page.query('#result').textContent ?? '', /^Stats reset!/);
    assert.equal(page.query('#result').classList.contains('tails-result'), false);
  });
});

describe('line circle rotator', () => {
  const rotator = { goldenPath: '/posts/line-circle-rotator/', script: 'posts/line-circle-rotator.ts' };

  test('offers powers of two and starts with two lines', async (t) => {
    const page = await loadPage(t, rotator);
    const options = [...page.query<HTMLSelectElement>('#select').options].map((option) => option.text);
    assert.deepEqual(options, ['2', '4', '8', '16', '32', '64', '128']);
    assert.equal(page.document.querySelectorAll('.circle span').length, 2);
    assert.equal(page.document.querySelectorAll('.circle line').length, 2);
  });

  test('spreads the chosen lines over 180 degrees and staggers them over two seconds', async (t) => {
    const page = await loadPage(t, rotator);
    page.setValue('#select', '2');
    const spans = [...page.document.querySelectorAll<HTMLElement>('.circle span')];
    const lines = [...page.document.querySelectorAll<HTMLElement>('.circle line')];

    assert.deepEqual(
      spans.map((span) => span.style.transform.match(/rotate\((.*)\)/)?.[1]),
      ['0deg', '45deg', '90deg', '135deg'],
    );
    assert.deepEqual(
      lines.map((line) => line.style.getPropertyValue('--animation-delay')),
      ['0ms', '500ms', '1000ms', '1500ms'],
    );
  });

  test('draws nothing until asked when animations are disabled', async (t) => {
    const page = await loadPage(t, { ...rotator, url: 'http://localhost/?disable-animations' });
    assert.equal(page.query('.circle').childElementCount, 0);
    page.setValue('#select', '1');
    assert.equal(page.document.querySelectorAll('.circle span').length, 2);
  });
});

describe('vertically centered siblings', () => {
  test('each button adds a random sentence to the text before it', async (t) => {
    const draws = [0, 0.9999];
    const page = await loadPage(t, {
      goldenPath: '/posts/vertically-center-siblings/',
      script: 'posts/vertically-center-siblings.ts',
      random: () => draws.shift() ?? 0,
    });
    const button = page.query('.shadow .button');
    const paragraph = button.previousElementSibling;
    assert.ok(paragraph instanceof page.window.HTMLElement);
    // jsdom doesn't derive innerText from the markup.
    paragraph.innerText = 'Start.';
    button.click();
    button.click();
    assert.equal(
      paragraph.innerText,
      'Start. Lorem ipsum dolor sit amet, consectetur adipiscing elit. Pellentesque sit amet nulla odio.',
    );
  });
});

describe('earth rotating sprite animation', () => {
  test('advances one frame per scrolled pixel and wraps after the last of 256', async (t) => {
    const page = await loadPage(t, {
      goldenPath: '/posts/earth-rotating-sprite-animation/',
      script: 'posts/earth-rotating-sprite-animation.ts',
    });
    const earth = page.query('#frame-container');
    const scrolls: Array<[number, string]> = [[10.7, '10'], [250, '250'], [260, '4']];
    scrolls.forEach(([scrollY, frame]) => {
      Object.defineProperty(page.window, 'scrollY', { value: scrollY, configurable: true });
      page.fire(page.document, 'scroll');
      page.runFrames(1);
      assert.equal(earth.dataset.number, frame);
    });
  });
});

describe('circle wave illusion', () => {
  test('toggles the animation and its icon, and sets the speed from the slider', async (t) => {
    const page = await loadPage(t, {
      goldenPath: '/posts/circle-wave-illusion/',
      script: 'posts/circle-wave-illusion.ts',
    });
    const container = page.query('.circle-container');
    const button = page.query('#animate-trigger');
    assert.equal(container.style.getPropertyValue('--duration'), '15s');
    page.setValue('input[type=range]', '3');
    assert.equal(container.style.getPropertyValue('--duration'), '3s');

    button.click();
    assert.ok(container.classList.contains('animate'));
    assert.ok(button.classList.contains('pause') && !button.classList.contains('play'));
    button.click();
    assert.equal(container.classList.contains('animate'), false);
    assert.ok(button.classList.contains('play') && !button.classList.contains('pause'));
  });
});

describe('in-view text animation', () => {
  test('marks headings and paragraphs as they enter and leave the view', async (t) => {
    const observed = new Map<Element, (isIntersecting: boolean) => void>();
    const margins = new Set<string | undefined>();
    const page = await loadPage(t, {
      goldenPath: '/posts/in-view-text-animation/',
      script: 'posts/in-view-text-animation.ts',
      setup: (window) => {
        /** Observer the test triggers by hand. */
        class IntersectionObserverStub {
          #callback: IntersectionObserverCallback;

          constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
            this.#callback = callback;
            margins.add(options?.rootMargin);
          }

          /** Remembers how to report on the target. */
          observe(target: Element): void {
            observed.set(target, (isIntersecting) => {
              const entry = { target, isIntersecting } as IntersectionObserverEntry;
              this.#callback([entry], this as unknown as IntersectionObserver);
            });
          }
        }
        Object.assign(window, { IntersectionObserver: IntersectionObserverStub });
      },
    });
    const heading = page.query('h1');
    assert.equal(observed.size, page.document.querySelectorAll('h1, h2, h3, h4, h5, h6, p').length);
    assert.deepEqual([...margins], ['-70px 0px -20px 0px']);

    observed.get(heading)?.(true);
    assert.equal(heading.getAttribute('in-view'), 'true');
    observed.get(heading)?.(false);
    assert.equal(heading.getAttribute('in-view'), 'false');
  });
});

describe('listening history page', () => {
  test('starts the dashboard and says so when its data is unreachable', async (t) => {
    const requested: string[] = [];
    const page = await loadPage(t, {
      goldenPath: '/music/listening-history/',
      script: 'posts/last-fm-scrobbles.ts',
      setup: (window) => {
        Object.assign(window, {
          fetch: (url: string) => {
            requested.push(url);
            return Promise.resolve({ ok: false, status: 503 });
          },
        });
      },
    });
    for (let turn = 0; turn < 5; turn += 1) await page.flush();

    assert.ok(requested.includes('/last-fm-history/reports/index.json'));
    assert.equal(page.query('last-updated').shadowRoot?.querySelector('time')?.textContent, 'Unknown');
    assert.match(page.query('[data-lfm-dashboard]').textContent ?? '', /That period couldn’t be loaded/);
  });
});

describe('video pages', () => {
  ['about', 'drums'].forEach((name) => {
    test(`the ${name} page plays its videos in a modal`, async (t) => {
      const page = await loadPage(t, { goldenPath: `/${name}/`, script: `${name}.ts` });
      const trigger = page.query('.yt-modal-trigger[data-video-id]');
      trigger.click();
      const video = page.query<HTMLIFrameElement>('.youtube-modal-container iframe');
      assert.ok(video.src.startsWith(`https://www.youtube.com/embed/${trigger.dataset.videoId}?`));
    });
  });
});

describe('server and client rendering experiment', () => {
  const root = 'example/ssr-csr-performance-experiment';

  test('the client-rendered page fills its container with a thousand colored squares', async (t) => {
    const page = await loadPage(t, { goldenPath: `/${root}/csr/`, script: `${root}/csr.ts` });
    const container = page.query('csr-container');
    const squares = [...container.shadowRoot?.querySelectorAll('csr-square') ?? []];
    const colors = squares.map((square) => (
      square.shadowRoot?.querySelector('style')?.textContent?.match(/rgb\((\d+),(\d+),(\d+)\)/)?.slice(1).map(Number)
    ));

    assert.equal(squares.length, 1000);
    colors.forEach((color) => {
      assert.equal(color?.length, 3);
      assert.ok(color?.every((channel) => channel <= 255));
    });
    assert.ok(new Set(colors.map(String)).size > 900, 'colors are random');
  });

  test('logs when its elements join and leave the page', async (t) => {
    const page = await loadPage(t, { goldenPath: `/${root}/csr/`, script: `${root}/csr.ts` });
    const log = t.mock.method(console, 'log', () => {});
    const container = page.query('csr-container');
    container.remove();
    assert.equal(log.mock.calls.filter((call) => call.arguments[0] === 'disconnected').length, 1001);
    page.document.body.append(container);
    assert.equal(log.mock.calls.filter((call) => call.arguments[0] === 'connected').length, 1001);
  });

  test('the server-rendered page needs no changes from its script', async (t) => {
    let before = '';
    const page = await loadPage(t, {
      goldenPath: `/${root}/ssr/`,
      script: `${root}/ssr.ts`,
      setup: (window) => {
        before = window.document.body.innerHTML;
      },
    });
    assert.ok(page.document.querySelectorAll('.square').length > 0);
    assert.equal(page.document.body.innerHTML, before);
  });
});
