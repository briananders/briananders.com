import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import {
  captureConsole, forgetModule, loadScript, makeTempDir, projectRoot, setEnv, stubModules
} from './helpers/script-runner.mts';

const require = createRequire(import.meta.url);
require('colors');

interface EjsHelpers {
  img: (params?: { src?: string; alt?: string; classes?: string[]; width?: number }) => string;
  lazyImage: (params?: { src?: string; lazy?: boolean; classes?: string[] }) => string;
  lazyVideo: (params?: {
    srcs?: { mobile: string; desktop: string };
    placeholders?: { mobile: string; desktop: string };
    attributes?: string[];
  }) => string;
  link: (text: string, locals: Record<string, unknown>) => string;
  buttonLink: (text: string, locals: Record<string, unknown>) => string;
  getFileContents: (src: string) => string;
  defaultLastFMModule: (albums?: boolean) => string;
}

/** Creates a solid PNG of the given size. */
function pngOf(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width, height, channels: 3, background: '#336699',
    },
  }).png().toBuffer();
}

/** Builds the template helpers on top of temporary src and package folders. */
function makeHelpers(t: TestContext, files: Record<string, string | Buffer> = {}): EjsHelpers {
  const root = makeTempDir(t, files);
  const createHelpers: (dir: Record<string, string>, pages: unknown[]) => EjsHelpers = require(
    '../build/helpers/ejs-functions.ts',
  );
  return createHelpers({
    src: `${root}/src/`,
    package: `${root}/package/`,
    build: `${projectRoot}/build/`,
    nodeModules: `${projectRoot}/node_modules/`,
  }, []);
}

describe('template media helpers', () => {
  test('lazyVideo reserves the poster\'s aspect ratio and switches source at the mobile width', async (t) => {
    const helpers = makeHelpers(t, {
      'package/images/desktop.png': await pngOf(200, 50),
      'package/images/mobile.png': await pngOf(60, 90),
    });
    const html = helpers.lazyVideo({
      srcs: { mobile: '/videos/m.mp4', desktop: '/videos/d.webm' },
      placeholders: { mobile: '/images/mobile.png', desktop: '/images/desktop.png' },
      attributes: ['controls'],
    });
    assert.match(html, /padding-top: 25%; --aspect-ratio: 0\.25;/);
    assert.match(html, /preload="none" controls\s+width="200"\s+height="50"\s+poster="\/images\/desktop\.png"/);
    assert.match(html, /<source src="\/videos\/d\.webm" media="\(min-width: 60px\)" type="video\/webm">/);
    assert.match(html, /<source src="\/videos\/m\.mp4" type="video\/mp4">/);
  });

  test('images carry classes and either lazy or high-priority loading', async (t) => {
    const helpers = makeHelpers(t, { 'package/a.png': await pngOf(20, 10) });
    const resized = helpers.img({ src: '/a.png', classes: ['wide', 'tall'], width: 5 });
    assert.match(resized, /height="10" width="5" class="wide tall"/);
    assert.match(helpers.lazyImage({ src: '/a.png', classes: ['wide'] }), /<img loading="lazy" .*class="wide"/);
    assert.match(helpers.lazyImage({ src: '/a.png', lazy: false }), /<img fetchpriority="high" loading="eager"/);
  });

  test('a missing source stops the build with the helper\'s name', (t) => {
    const helpers = makeHelpers(t);
    assert.throws(() => helpers.img(), /img is missing src/);
    assert.throws(() => helpers.lazyImage(), /lazyImage is missing src/);
    assert.throws(() => helpers.lazyVideo(), /lazyVideo is missing srcs/);
    assert.throws(() => helpers.lazyVideo({ srcs: { mobile: 'a', desktop: 'b' } }), /missing placeholders/);
    assert.throws(() => helpers.link('Home', {}), /missing href/);
  });
});

describe('template markup helpers', () => {
  test('links get a class for their type, and only external ones open elsewhere', (t) => {
    const helpers = makeHelpers(t);
    assert.equal(
      helpers.buttonLink('Go', { href: '/about/' }),
      '<a itemprop="url" type="button" href="/about/" class="button">Go</a>',
    );
    assert.match(helpers.link('Out', { href: 'https://x.test/' }), /rel="noopener"/);
    assert.doesNotMatch(helpers.link('In', { href: '/' }), /rel=/);
  });

  test('getFileContents optimizes SVGs and returns other files unchanged', (t) => {
    const helpers = makeHelpers(t, {
      'src/a.svg': '<svg xmlns="http://www.w3.org/2000/svg"><!-- note --><path d="M0 0h1"/></svg>',
      'src/a.txt': '<!-- note -->',
    });
    assert.doesNotMatch(helpers.getFileContents('a.svg'), /note/);
    assert.equal(helpers.getFileContents('a.txt'), '<!-- note -->');
  });

  test('the Last.fm placeholder has an album line only for albums', (t) => {
    const helpers = makeHelpers(t);
    assert.match(helpers.defaultLastFMModule(), /item album[\s\S]*Loading album name[\s\S]*Loading album cover/);
    const artist = helpers.defaultLastFMModule(false);
    assert.match(artist, /item artist[\s\S]*Loading artist cover/);
    assert.doesNotMatch(artist, /album/);
  });
});

describe('template errors', () => {
  type BundleEjs = (configs: Record<string, unknown>) => Promise<void>;

  interface BrokenSite {
    bundle: () => Promise<void>;
    read: (file: string) => string;
    notifications: Array<{ title: string }>;
    events: string[];
  }

  /** Prepares a site whose only page has a broken template, and a recorder for desktop notifications. */
  function brokenSite(t: TestContext, nodeEnv: string | undefined): BrokenSite {
    // site-data.ts asks git for the commit unless one is given.
    setEnv(t, { NODE_ENV: nodeEnv, COMMIT_HASH: 'abc' });
    const root = makeTempDir(t, {
      'package.json': '{}',
      'src/layout/base.ejs': '<main><%- content %></main>',
      'src/templates/broken.ejs': '---\ntitle: Broken\nlayout: base\n---\n<% throw new Error("<b> & \'q\'") %>',
      'src/templates/fine.ejs': '---\ntitle: Fine\nlayout: base\n---\n<h1><%= title %></h1>',
    });
    const notifications: Array<{ title: string }> = [];
    stubModules(t, { 'node-notifier': { notify: (note: { title: string }) => { notifications.push(note); } } });
    forgetModule(t, './build/helpers/production.ts');
    forgetModule(t, './build/constants/site-data.ts');
    captureConsole(t);
    const buildEvents = new EventEmitter();
    const events: string[] = [];
    buildEvents.on('templates-moved', () => events.push('templatesMoved'));
    const bundleEJS = loadScript(t, 'build/bundlers/bundle-ejs.ts') as BundleEjs;
    return {
      notifications,
      events,
      read: (file) => readFileSync(`${root}/package/${file}`, 'utf8'),
      bundle: () => bundleEJS({
        buildEvents,
        pageMappingData: [],
        dir: {
          root: `${root}/`,
          src: `${root}/src/`,
          package: `${root}/package/`,
          build: `${projectRoot}/build/`,
          nodeModules: `${projectRoot}/node_modules/`,
        },
      }),
    };
  }

  test('in development, show an escaped error page and still build the other pages', async (t) => {
    const site = brokenSite(t, undefined);
    await site.bundle();
    const page = site.read('broken/index.html');
    assert.match(page, /There was an error\./);
    assert.match(page, /&lt;b&gt; &amp; &#039;q&#039;/);
    assert.equal(site.notifications[0].title, 'Template Error');
    assert.match(site.read('fine/index.html'), /<main>\s*<h1>Fine<\/h1><\/main>/);
    assert.deepEqual(site.events, ['templatesMoved']);
  });

  test('in production, fail the build', async (t) => {
    const site = brokenSite(t, 'production');
    await assert.rejects(site.bundle(), /<b> & 'q'/);
    assert.deepEqual(site.events, []);
    assert.deepEqual(site.notifications, []);
  });
});
