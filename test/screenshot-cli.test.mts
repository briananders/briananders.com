import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type net from 'node:net';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { FakeBrowserOptions, FakeRoute } from './helpers/fake-playwright.mts';
import { FakeBrowser } from './helpers/fake-playwright.mts';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, loadScript, makeTempDir, setEnv, stubModules, trackServers, until
} from './helpers/script-runner.mts';

interface ScreenshotModule {
  launchBrowser: () => Promise<unknown>;
  routeRequests: (
    page: { route: (pattern: string, handler: (route: FakeRoute) => Promise<unknown>) => Promise<void> },
    baseUrl: string,
    onFailure?: (requestUrl: string, message: string) => void,
  ) => Promise<void>;
}

interface CliRun {
  browser: FakeBrowser;
  servers: net.Server[];
  output: ConsoleOutput;
  exitCodes: Array<number | undefined>;
  exitCode: typeof process.exitCode;
  out: string;
}

const FITTING_PAGE = '<body data-height="1000"><main data-box="0,0,360,1000"></main></body>';

/** Runs the screenshot CLI against a temporary site with a fake browser. */
async function runCli(
  t: TestContext,
  files: Record<string, string>,
  argv: string[],
  settings: FakeBrowserOptions = {},
): Promise<CliRun> {
  setEnv(t, { NODE_EXTRA_CA_CERTS: undefined });
  const browser = new FakeBrowser(settings);
  stubModules(t, { playwright: { chromium: { launch: async () => browser } } });
  const servers = trackServers(t);
  const output = captureConsole(t);
  const exitCodes = captureExit(t);
  const out = makeTempDir(t);
  const previousExitCode = process.exitCode;

  loadScript(t, 'bin/screenshot.ts', {
    argv: [`--dir=${makeTempDir(t, files)}`, `--out=${out}`, ...argv], asMain: true,
  });
  await until(
    () => exitCodes.length > 0 || output.log.some((line) => /Layout (check passed|problems)/.test(line)),
    'the run finishes',
  );
  const { exitCode } = process;
  // The CLI reports layout problems through process.exitCode, which would fail this test file.
  process.exitCode = previousExitCode;
  return {
    browser, servers, output, exitCodes, exitCode, out,
  };
}

/** Reads an image's pixel size. */
async function sizeOf(file: string): Promise<[number, number]> {
  const { width = 0, height = 0 } = await sharp(file).metadata();
  return [width, height];
}

describe('screenshot CLI', () => {
  test('captures each width at full page height and stitches them into a cropped sheet', async (t) => {
    const run = await runCli(
      t,
      { 'index.html': FITTING_PAGE, 'about/index.html': FITTING_PAGE },
      ['--widths=360,600', '--sheet-height=500', '/about/', '/'],
    );
    assert.deepEqual(readdirSync(run.out).sort(), ['about', 'home']);
    assert.deepEqual(
      readdirSync(path.join(run.out, 'about')).sort(),
      ['360-dark.png', '600-dark.png', 'sheet-dark-360-600.png'],
    );
    assert.deepEqual(await sizeOf(path.join(run.out, 'about/360-dark.png')), [360, 1000]);
    // 32px padding around 360 + 32 gap + 600; heading and label rows above a 500px crop.
    assert.deepEqual(await sizeOf(path.join(run.out, 'about/sheet-dark-360-600.png')), [1056, 672]);

    assert.ok(run.output.log.includes('\nLayout check passed at 360, 600px.'));
    assert.equal(run.exitCode, undefined);
    assert.ok(run.browser.closed && run.browser.pages.every((page) => page.closed));
    assert.equal(run.servers[0].listening, false);
  });

  test('starts a new sheet per scheme and width group, scaled to at most 1600px wide', async (t) => {
    const run = await runCli(
      t,
      { 'index.html': FITTING_PAGE },
      ['--widths=1440,1024,360', '--schemes=dark,light'],
    );
    assert.deepEqual(readdirSync(path.join(run.out, 'home')).filter((name) => name.startsWith('sheet')).sort(), [
      'sheet-dark-1440-1024.png', 'sheet-dark-360.png', 'sheet-light-1440-1024.png', 'sheet-light-360.png'
    ]);
    const [width] = await sizeOf(path.join(run.out, 'home/sheet-dark-1440-1024.png'));
    assert.equal(width, 1600);
    assert.deepEqual(
      run.browser.pages.map(({ options }) => options.colorScheme),
      ['dark', 'dark', 'dark', 'light', 'light', 'light'],
    );
  });

  test('exits 2 and names the worst three elements that cross the viewport edge', async (t) => {
    const escaping = [400, 420, 440, 460].map((width) => `<div id="w${width}" data-box="0,0,${width},10"></div>`);
    const run = await runCli(t, { 'index.html': `<body>${escaping.join('')}</body>` }, ['--widths=360']);
    assert.equal(run.exitCode, 2);
    assert.deepEqual(run.output.log.filter((line) => line.startsWith('  / @')), [
      '  / @ 360px dark: div#w460 extends 100px past the viewport edge',
      '  / @ 360px dark: div#w440 extends 80px past the viewport edge',
      '  / @ 360px dark: div#w420 extends 60px past the viewport edge',
      '  / @ 360px dark: …and 1 more'
    ]);
    assert.ok(readdirSync(path.join(run.out, 'home')).includes('sheet-dark-360.png'), 'the sheet is still written');
  });

  test('reports loading problems once each, without analytics or duplicate resource errors', async (t) => {
    const html = `<body>
      <img src="/missing.png"><script src="https://www.googletagmanager.com/gtm.js"></script></body>`;
    const run = await runCli(t, { 'index.html': html }, ['--widths=360'], {
      neverIdle: true,
      onLoad: (page) => {
        page.emit('pageerror', new Error('x is not defined'));
        page.emit('pageerror', new Error('x is not defined'));
        page.emit('console', { type: () => 'error', text: () => 'bad data' });
        page.emit('console', { type: () => 'error', text: () => 'Failed to load resource: 404' });
        page.emit('console', { type: () => 'log', text: () => 'hello' });
        page.emit('requestfailed', { url: () => 'https://fonts.test/a.woff2', failure: () => null });
        page.emit('requestfailed', {
          url: () => 'https://fonts.test/b.woff2', failure: () => ({ errorText: 'net::ERR_TIMED_OUT' }),
        });
      },
    });
    const problems = run.output.log
      .filter((line) => line.startsWith('  / @'))
      .map((line) => line.replace('  / @ 360px dark: ', '').replace(/localhost:\d+/, 'localhost'));
    assert.deepEqual(problems, [
      'HTTP 404: http://localhost/missing.png',
      'page error: x is not defined',
      'console error: bad data',
      'request failed (unknown error): https://fonts.test/a.woff2',
      'request failed (net::ERR_TIMED_OUT): https://fonts.test/b.woff2',
      'network did not go idle within 10s'
    ]);
  });

  test('exits 1 before launching a browser when the site is not built', async (t) => {
    const run = await runCli(t, {}, []);
    assert.deepEqual(run.exitCodes, [1]);
    assert.match(run.output.log[0], /has no index\.html\. Run `npm run build` first\./);
    assert.deepEqual([run.servers.length, run.browser.pages.length], [0, 0]);
  });
});

describe('launchBrowser', () => {
  const missingBrowser = new Error("browserType.launch: Executable doesn't exist at /x/chrome");

  /** Loads launchBrowser with a Chromium whose bundled executable fails to launch. */
  function loadWithFailure(t: TestContext, failure: Error): {
    launchBrowser: ScreenshotModule['launchBrowser']; launches: unknown[];
  } {
    const launches: unknown[] = [];
    stubModules(t, {
      playwright: {
        chromium: {
          launch: async (options?: { executablePath: string }) => {
            launches.push(options);
            if (!options) throw failure;
            return 'fallback browser';
          },
        },
      },
    });
    const { launchBrowser } = loadScript(t, 'bin/screenshot.ts') as ScreenshotModule;
    return { launchBrowser, launches };
  }

  test('uses a preinstalled Chromium when Playwright has not downloaded one', async (t) => {
    const chromium = path.join(makeTempDir(t, { chromium: '' }), 'chromium');
    setEnv(t, { CHROMIUM_PATH: chromium });
    const { launchBrowser, launches } = loadWithFailure(t, missingBrowser);
    assert.equal(await launchBrowser(), 'fallback browser');
    assert.deepEqual(launches, [undefined, { executablePath: chromium }]);
  });

  test('explains how to install Chromium when there is no fallback', async (t) => {
    setEnv(t, { CHROMIUM_PATH: path.join(makeTempDir(t), 'nowhere') });
    const { launchBrowser } = loadWithFailure(t, missingBrowser);
    await assert.rejects(launchBrowser(), (error: Error) => {
      assert.match(error.message, /npx playwright install chromium/);
      assert.equal(error.cause, missingBrowser);
      return true;
    });
  });

  test('does not hide other launch failures behind the fallback', async (t) => {
    setEnv(t, { CHROMIUM_PATH: path.join(makeTempDir(t, { chromium: '' }), 'chromium') });
    const { launchBrowser, launches } = loadWithFailure(t, new Error('sandbox denied'));
    await assert.rejects(launchBrowser(), /sandbox denied/);
    assert.equal(launches.length, 1);
  });
});

describe('routeRequests', () => {
  const baseUrl = 'http://localhost:4000';

  /** Sends one URL through the route handler and returns what happened to it. */
  async function routeOne(t: TestContext, url: string, fetchError?: Error): Promise<{
    outcome: unknown[]; failures: string[][];
  }> {
    const { routeRequests } = loadScript(t, 'bin/screenshot.ts') as ScreenshotModule;
    const outcome: unknown[] = [];
    const failures: string[][] = [];
    await routeRequests({
      route: async (_pattern, handler) => {
        await handler({
          request: () => ({ url: () => url }),
          abort: async () => { outcome.push('abort'); },
          continue: async () => { outcome.push('continue'); },
          fetch: async () => {
            if (fetchError) throw fetchError;
            return 'node response';
          },
          fulfill: async ({ response }) => { outcome.push('fulfill', response); },
        });
      },
    }, baseUrl, (requestUrl, message) => failures.push([requestUrl, message]));
    return { outcome, failures };
  }

  test('blocks analytics and lets everything else through', async (t) => {
    setEnv(t, { NODE_EXTRA_CA_CERTS: undefined });
    assert.deepEqual((await routeOne(t, 'https://www.google-analytics.com/collect')).outcome, ['abort']);
    assert.deepEqual((await routeOne(t, 'https://fonts.test/a.woff2')).outcome, ['continue']);
  });

  test('fetches only third-party requests through Node when extra CAs are configured', async (t) => {
    setEnv(t, { NODE_EXTRA_CA_CERTS: '/certs/proxy.pem' });
    assert.deepEqual((await routeOne(t, 'https://fonts.test/a.woff2')).outcome, ['fulfill', 'node response']);
    assert.deepEqual((await routeOne(t, `${baseUrl}/main.css`)).outcome, ['continue']);
  });

  test('aborts a request Node cannot fetch and reports the first line of the reason', async (t) => {
    setEnv(t, { NODE_EXTRA_CA_CERTS: '/certs/proxy.pem' });
    const url = 'https://fonts.test/a.woff2';
    const { outcome, failures } = await routeOne(t, url, new Error('getaddrinfo ENOTFOUND\nCall log: …'));
    assert.deepEqual(outcome, ['abort']);
    assert.deepEqual(failures, [[url, 'getaddrinfo ENOTFOUND']]);
  });
});
