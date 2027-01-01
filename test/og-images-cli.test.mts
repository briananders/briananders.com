import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  existsSync, mkdirSync, readdirSync, writeFileSync
} from 'node:fs';
import type net from 'node:net';
import path from 'node:path';
import sharp from 'sharp';
import type { OgImageRecipe, PageMappingEntry } from '../build/types.ts';
import type { FakeBrowserOptions } from './helpers/fake-playwright.mts';
import { FakeBrowser } from './helpers/fake-playwright.mts';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, loadScript, makeTempDir, projectRoot, setEnv, stubModules, trackServers, until
} from './helpers/script-runner.mts';

const require = createRequire(import.meta.url);
const seo: { ogImagePath: (pagePath: string) => string } = require('../build/helpers/seo.ts');

interface SitePage {
  body: string;
  recipe?: OgImageRecipe;
}

interface OgRun {
  browser: FakeBrowser;
  servers: net.Server[];
  output: ConsoleOutput;
  exitCodes: Array<number | undefined>;
  exitCode: typeof process.exitCode;
  /** Stands in for `src/`. */
  src: string;
  /** Holds the review sheets. */
  out: string;
}

interface OgOptions {
  argv?: string[];
  settings?: FakeBrowserOptions;
  /** Files already in the review sheet folder. */
  oldSheets?: string[];
}

/** Runs the og-images CLI on temporary pages, keeping every write inside a temporary folder. */
async function runCli(t: TestContext, pages: Record<string, SitePage>, {
  argv = [], settings, oldSheets = [],
}: OgOptions = {}): Promise<OgRun> {
  setEnv(t, { NODE_EXTRA_CA_CERTS: undefined });
  const work = makeTempDir(t);
  const src = path.join(work, 'src');
  const out = path.join(work, 'sheets');
  mkdirSync(out);
  oldSheets.forEach((name) => writeFileSync(path.join(out, name), ''));
  const site = makeTempDir(t, {
    'index.html': '',
    ...Object.fromEntries(Object.entries(pages).map(([url, { body }]) => [`${url}index.html`, body])),
  });

  const browser = new FakeBrowser(settings);
  stubModules(t, {
    playwright: { chromium: { launch: async () => browser } },
    './build/page-mapping-data.ts': ({ pageMappingData }: { pageMappingData: PageMappingEntry[] }) => {
      Object.entries(pages).forEach(([url, { recipe }]) => {
        pageMappingData.push({ url: url.slice(1), data: { ogImage: recipe } });
      });
    },
    // The CLI always writes under the repo's src/, so send that path to the temporary folder instead.
    './build/helpers/seo.ts': {
      ...seo,
      ogImagePath: (page: string) => path.relative(
        path.join(projectRoot, 'src'),
        path.join(src, seo.ogImagePath(page)),
      ),
    },
  });
  const servers = trackServers(t);
  const output = captureConsole(t);
  const exitCodes = captureExit(t);
  const previousExitCode = process.exitCode;

  loadScript(t, 'bin/og-images.ts', { argv: [`--dir=${site}`, `--out=${out}`, ...argv], asMain: true });
  await until(
    () => exitCodes.length > 0 || output.log.some((line) => line.startsWith('\nRun a build')),
    'the run finishes',
  );
  const { exitCode } = process;
  // Failed captures set process.exitCode, which would fail this test file.
  process.exitCode = previousExitCode;
  return {
    browser, servers, output, exitCodes, exitCode, src, out,
  };
}

/** Reads the RGB color of one pixel. */
async function pixelAt(file: string, left: number, top: number): Promise<number[]> {
  const pixel = await sharp(file).extract({
    left, top, width: 1, height: 1,
  }).raw().toBuffer();
  return [...pixel];
}

const CANVAS = '<canvas id="canvas" data-box="100,300,400,200"></canvas>';

describe('og-images CLI', () => {
  test('writes a 1200×630 JPEG of the element where the build looks for it', async (t) => {
    const run = await runCli(t, {
      '/posts/coin/': { body: CANVAS, recipe: { selector: '#canvas', padding: 20, scale: 3 } },
      '/about/': { body: '<p>no recipe</p>' },
    });
    const file = path.join(run.src, 'images/og/posts/coin.jpg');
    const { format, width, height } = await sharp(file).metadata();
    assert.deepEqual([format, width, height], ['jpeg', 1200, 630]);

    const [page, ...others] = run.browser.pages;
    assert.equal(others.length, 0, 'a page without a recipe is skipped');
    assert.deepEqual(page.options.viewport, { width: 1200, height: 900 });
    assert.equal(page.options.deviceScaleFactor, 3);
    assert.deepEqual(page.clips, [{
      x: 80, y: 0, width: 440, height: 240,
    }], 'the element is scrolled to the top, less its padding');
    assert.deepEqual(page.waits, [1500]);
    assert.ok(page.closed && run.browser.closed);
    assert.equal(run.servers[0].listening, false);
    assert.equal(run.exitCode, undefined);
  });

  test('captures only the pages named on the command line', async (t) => {
    const recipe = { selector: '#canvas' };
    const run = await runCli(t, {
      '/a/': { body: CANVAS, recipe }, '/b/': { body: CANVAS, recipe },
    }, { argv: ['b/'] });
    assert.deepEqual(readdirSync(path.join(run.src, 'images/og')), ['b.jpg']);
  });

  test('contain fills the bars with the surrounding color instead of cropping', async (t) => {
    const run = await runCli(t, {
      '/tall/': {
        body: '<i id="tall" data-box="0,0,100,800"></i>', recipe: { selector: '#tall', fit: 'contain', scale: 1 },
      },
    }, { settings: { color: '#ff0000' } });
    const [red, green, blue] = await pixelAt(path.join(run.src, 'images/og/tall.jpg'), 5, 5);
    assert.ok(red > 245 && green < 10 && blue < 10, `the bar is ${red},${green},${blue}`);
  });

  test('runs every kind of recipe action in order', async (t) => {
    const body = `${CANVAS}<button id="play"></button><input id="n"><select id="count"></select>
      <section id="deep" data-box="0,700,10,10"></section>`;
    const actions = [
      { click: '#play' },
      { click: ['#canvas', 0.25, 0.5] },
      { fill: ['#n', 11] },
      { press: ['#n', 'Enter'] },
      { select: ['#count', 3] },
      { hover: '#play' },
      { drag: ['#canvas', [[0, 0], [0.5, 0.5], [1, 1]]] },
      { wait: 250 }
    ];
    const run = await runCli(t, { '/x/': { body, recipe: { selector: '#canvas', actions } } });
    const [page] = run.browser.pages;
    // The canvas is scrolled to the top first, so its box starts at 100,0.
    assert.deepEqual(page.actions, [
      ['click', '#play'],
      ['mouse.click', 200, 100],
      ['fill', '#n', '11'],
      ['press', '#n', 'Enter'],
      ['selectOption', '#count', '3'],
      ['hover', '#play'],
      ['mouse.move', 100, 0],
      ['mouse.down'],
      ['mouse.move', 300, 100],
      ['mouse.move', 500, 200],
      ['mouse.up']
    ]);
    assert.deepEqual(page.waits, [250, 1500]);
    assert.deepEqual(run.output.log.filter((line) => line.includes('FAILED')), []);
  });

  test('scrolls to a number or an element, and brings back a capture area pushed out of view', async (t) => {
    const body = `${CANVAS}<div id="long" data-box="0,0,600,3000"></div><h2 id="deep" data-box="0,1400,10,10"></h2>`;
    const run = await runCli(t, {
      '/canvas/': { body, recipe: { selector: '#canvas', actions: [{ scroll: '#deep' }] } },
      '/number/': { body, recipe: { selector: '#long', actions: [{ scroll: 1800 }] } },
      '/selector/': { body, recipe: { selector: '#long', actions: [{ scroll: '#deep' }, { scroll: '#absent' }] } },
    });
    const [canvas, number, selector] = run.browser.pages;
    assert.deepEqual(canvas.clips, [{
      x: 100, y: 0, width: 400, height: 200,
    }], 'an element that fits is scrolled back into view');
    assert.deepEqual(canvas.waits, [1500, 100]);
    assert.equal(number.dom.window.scrollY, 1800, 'an element taller than the viewport stays where it was scrolled');
    assert.equal(selector.dom.window.scrollY, 1400);
    assert.equal(number.clips[0].height, 900, 'the capture never exceeds the viewport');
  });

  test('hides fixed and sticky elements outside the capture unless told not to', async (t) => {
    const body = `<header id="header" style="position: sticky"></header>
      <div id="wrapper" style="position: fixed"><main id="main" data-box="0,0,600,400">
      <b id="inner" style="position: sticky"></b></main></div><p id="plain"></p>`;
    const run = await runCli(t, {
      '/hide/': { body, recipe: { selector: '#main' } },
      '/keep/': { body, recipe: { selector: '#main', hideFixed: false } },
    });
    const [hide, keep] = run.browser.pages.map(({ dom }) => Array
      .from(dom.window.document.querySelectorAll<HTMLElement>('[id]'))
      .filter((element) => element.style.visibility === 'hidden')
      .map((element) => element.id));
    assert.deepEqual(hide, ['header']);
    assert.deepEqual(keep, []);
  });

  test('a broken recipe fails the run but not the pages after it', async (t) => {
    const run = await runCli(t, {
      '/a-missing/': { body: CANVAS, recipe: { selector: '#nope' } },
      '/b-empty/': { body: '<i id="x" data-box="0,0,0,0"></i>', recipe: { selector: '#x' } },
      '/c-outside/': { body: '<i id="x" data-box="1300,0,50,50"></i>', recipe: { selector: '#x' } },
      '/d-unclickable/': {
        body: `${CANVAS}<i id="x"></i>`, recipe: { selector: '#canvas', actions: [{ click: ['#x', 0, 0] }] },
      },
      '/e-undraggable/': {
        body: `${CANVAS}<i id="x"></i>`, recipe: { selector: '#canvas', actions: [{ drag: ['#x', [[0, 0], [1, 1]]] }] },
      },
      '/f-good/': { body: CANVAS, recipe: { selector: '#canvas' } },
    });
    assert.equal(run.exitCode, 1);
    assert.deepEqual(readdirSync(path.join(run.src, 'images/og')), ['f-good.jpg']);
    assert.deepEqual(run.output.log.slice(-5), [
      '  /a-missing/: Timeout waiting for #nope',
      '  /b-empty/: /b-empty/: #x has no size',
      '  /c-outside/: /c-outside/: #x is outside the viewport',
      '  /d-unclickable/: Element #x has no bounding box',
      '  /e-undraggable/: Element #x has no bounding box'
    ]);
    assert.ok(run.browser.pages.every((page) => page.closed));
  });

  test('lists page errors and a busy network under the page they came from', async (t) => {
    const run = await runCli(t, { '/a/': { body: CANVAS, recipe: { selector: '#canvas' } } }, {
      settings: { neverIdle: true, onLoad: (page) => page.emit('pageerror', new Error('x is not defined')) },
    });
    assert.match(run.output.log[0], /^\/a\/ → /);
    assert.deepEqual(run.output.log.slice(1, 3), [
      '  page error: x is not defined', '  network did not go idle within 10s'
    ]);
  });

  test('tiles nine captures per review sheet and removes sheets from a larger earlier run', async (t) => {
    const recipe = {
      selector: '#canvas', width: 600, height: 400, scale: 1,
    };
    const pages = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/p${i}/`, { body: CANVAS, recipe }]));
    const run = await runCli(t, pages, { oldSheets: ['sheet-07.png', 'notes.txt'] });
    assert.deepEqual(readdirSync(run.out).sort(), ['notes.txt', 'sheet-01.png', 'sheet-02.png']);
    // Three 480px thumbnails across with 24px gutters; each row is a 252px image and a 36px label.
    const full = await sharp(path.join(run.out, 'sheet-01.png')).metadata();
    const last = await sharp(path.join(run.out, 'sheet-02.png')).metadata();
    assert.deepEqual([full.width, full.height], [1536, 960]);
    assert.deepEqual([last.width, last.height], [1536, 336]);
  });

  test('exits 1 before opening a browser for a page without a recipe or an unbuilt site', async (t) => {
    const pages = { '/a/': { body: CANVAS } };
    const noRecipe = await runCli(t, pages, { argv: ['/a/'] });
    assert.deepEqual(noRecipe.exitCodes, [1]);
    assert.deepEqual(noRecipe.output.log, ['/a/ has no ogImage recipe in its front matter']);
    assert.equal(noRecipe.browser.pages.length, 0);

    const unbuilt = await runCli(t, pages, { argv: [`--dir=${makeTempDir(t)}`] });
    assert.deepEqual(unbuilt.exitCodes, [1]);
    assert.match(unbuilt.output.log[0], /has no index\.html/);
    assert.equal(existsSync(unbuilt.src), false);
  });
});
