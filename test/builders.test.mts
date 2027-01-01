import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { BuildConfigs, BuildEventsMap } from '../build/types.ts';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, loadScript, projectRoot, stubModules
} from './helpers/script-runner.mts';

const require = createRequire(import.meta.url);
require('colors');
const BUILD_EVENTS: BuildEventsMap = require('../build/constants/build-events.ts');

type Builder = (configs: BuildConfigs) => void;

const SRC = '/site/briananders.com/src/';

/** Builds a config object with every stage still pending. */
function makeConfigs(): BuildConfigs {
  return {
    BUILD_EVENTS,
    buildEvents: new EventEmitter(),
    completionFlags: {
      JS_IS_MINIFIED: false,
      CSS_IS_MINIFIED: false,
      HTML_IS_MINIFIED: false,
      IMAGES_ARE_MOVED: false,
      VIDEOS_ARE_MOVED: false,
      ASSET_HASH: {
        IMAGES: false, CSS: false, JS: false, DONE: false,
      },
      SITE_MAP: false,
      GZIP: false,
      PREVIEW_READY: false,
    },
    debug: false,
    dir: {
      root: '/site/briananders.com/',
      src: SRC,
      package: '/site/briananders.com/package/',
      dist: '/site/briananders.com/dist/',
      build: `${projectRoot}/build/`,
      nodeModules: '/site/briananders.com/node_modules/',
    },
    hashingFileNameList: {},
    pageMappingData: [],
    isGoldenBuild: false,
  };
}

describe('golden builder', () => {
  /** Wires the golden builder to recording stages. */
  function build(t: TestContext): { configs: BuildConfigs; calls: string[] } {
    const calls: string[] = [];
    const configs = makeConfigs();
    /** Creates a stage that records its name when it gets the shared configs. */
    const stage = (name: string) => (received: BuildConfigs): void => {
      assert.equal(received, configs);
      calls.push(name);
    };
    stubModules(t, {
      './build/helpers/check-done.ts': stage('checkDone'),
      './build/optimize/minify-html.ts': stage('minifyHTML'),
      './build/optimize/minify-js.ts': stage('minifyJS'),
    });
    (loadScript(t, 'build/golden-builder.ts') as Builder)(configs);
    return { configs, calls };
  }

  test('marks hashing and gzip as done, and nothing else', (t) => {
    const { configs, calls } = build(t);
    const expected = makeConfigs().completionFlags;
    expected.ASSET_HASH = {
      IMAGES: true, CSS: true, JS: true, DONE: true,
    };
    expected.GZIP = true;
    assert.deepEqual(configs.completionFlags, expected);
    assert.deepEqual(calls, [], 'no stage runs before its event');
  });

  test('minifies bundled scripts and rendered templates', (t) => {
    const { configs, calls } = build(t);
    configs.buildEvents.emit(BUILD_EVENTS.jsMoved);
    configs.buildEvents.emit(BUILD_EVENTS.templatesMoved);
    assert.deepEqual(calls, ['minifyJS', 'checkDone', 'minifyHTML', 'checkDone']);
  });

  test('every other stage only checks whether the build is finished', (t) => {
    const { configs, calls } = build(t);
    // assetsMoved has no listener: it fires together with the image and video events.
    const minified = [BUILD_EVENTS.jsMoved, BUILD_EVENTS.templatesMoved, BUILD_EVENTS.assetsMoved];
    const others = Object.values(BUILD_EVENTS).filter((event) => !minified.includes(event));
    others.forEach((event) => {
      calls.length = 0;
      configs.buildEvents.emit(event);
      assert.deepEqual(calls, ['checkDone'], event);
    });
  });
});

describe('preview builder', () => {
  interface PreviewRun {
    configs: BuildConfigs;
    /** Rebuild calls as `[stage, changed file]`. */
    calls: Array<[string, string?]>;
    watchers: Map<string, EventEmitter>;
    output: ConsoleOutput;
    exitCodes: Array<number | undefined>;
    change: (file: string, event?: string) => string[];
  }

  /** Starts the preview builder with fake file watchers and recording stages. */
  function start(t: TestContext, { ready = true } = {}): PreviewRun {
    const calls: PreviewRun['calls'] = [];
    const watchers = new Map<string, EventEmitter>();
    /** Creates a stage called with the configs first and maybe a file. */
    const stage = (name: string) => (_configs: BuildConfigs, file?: string): void => { calls.push([name, file]); };
    /** Creates a stage called with the changed file first. */
    const fileStage = (name: string) => (file: string): void => { calls.push([name, file]); };
    stubModules(t, {
      chokidar: {
        watch: (target: string) => {
          const watcher = new EventEmitter();
          watchers.set(target, watcher);
          return watcher;
        },
      },
      './build/bundlers/bundle-js.ts': stage('bundleJS'),
      './build/bundlers/bundle-scss.ts': stage('bundleSCSS'),
      './build/page-mapping-data.ts': stage('compilePageMappingData'),
      './build/move-assets.ts': {
        moveOneImage: fileStage('moveOneImage'),
        moveOneVideo: fileStage('moveOneVideo'),
        moveOneTxtFile: fileStage('moveOneTxtFile'),
        moveOneDownload: fileStage('moveOneDownload'),
      },
      './build/helpers/generate-build-txt.ts': stage('generateBuildTxt'),
      './build/helpers/generate-redirects.ts': stage('generateRedirects'),
      './build/helpers/commit-hash.ts': Object.assign(() => 'abc', {
        clear: () => { calls.push(['clearCommitHash']); },
      }),
    });
    const output = captureConsole(t);
    const exitCodes = captureExit(t);
    const configs = makeConfigs();
    (loadScript(t, 'build/preview-builder.ts') as Builder)(configs);
    if (ready) watchers.forEach((watcher) => watcher.emit('ready'));

    return {
      configs,
      calls,
      watchers,
      output,
      exitCodes,
      /** Reports a source file event and returns the rebuild stages it started. */
      change: (file, event = 'change') => {
        calls.length = 0;
        watchers.get(SRC)?.emit(event, `${SRC}${file}`);
        calls.filter(([, changed]) => changed).forEach(([, changed]) => assert.equal(changed, `${SRC}${file}`));
        return calls.map(([name]) => name);
      },
    };
  }

  const refresh = ['clearCommitHash', 'generateBuildTxt'];
  const dispatches: Array<[string, string[]]> = [
    ['ts/posts/a.ts', ['bundleJS']],
    ['ts/_components/a.TSX', ['bundleJS']],
    ['ts/_components/a.scss', ['bundleJS']],
    ['ts/notes.md', []],
    ['styles/main.scss', ['bundleSCSS', 'bundleJS', 'compilePageMappingData']],
    ['templates/index.html.ejs', ['compilePageMappingData']],
    ['partials/header.ejs', ['compilePageMappingData']],
    ['layout/base.ejs', ['compilePageMappingData']],
    ['images/a.png', ['moveOneImage']],
    ['videos/a.mp4', ['moveOneVideo']],
    ['downloads/a.txt', ['moveOneDownload']],
    ['data/a.json', ['moveOneTxtFile']],
    ['robots.txt', ['moveOneTxtFile']]
  ];

  test('rebuilds only what a changed source file affects, and refreshes the build id', (t) => {
    const { change } = start(t);
    dispatches.forEach(([file, stages]) => assert.deepEqual(change(file), [...refresh, ...stages], file));
  });

  test('handles added and removed files and folders like changes', (t) => {
    const { change } = start(t);
    ['add', 'unlink', 'addDir', 'unlinkDir'].forEach((event) => {
      assert.deepEqual(change('images/a.png', event), [...refresh, 'moveOneImage'], event);
    });
  });

  test('ignores .DS_Store and does not rewrite build.txt because build.txt changed', (t) => {
    const { change, output } = start(t);
    assert.deepEqual(change('images/.DS_Store'), []);
    assert.deepEqual(output.log, []);
    assert.deepEqual(change('build.txt'), ['moveOneTxtFile']);
  });

  test('ignores files found by the initial scan', (t) => {
    const { change, watchers, calls, exitCodes } = start(t, { ready: false });
    assert.deepEqual(change('images/a.png', 'add'), []);
    watchers.get(`${projectRoot}/build/`)?.emit('add', '/build/a.ts');
    watchers.get('/site/briananders.com/redirects.txt')?.emit('change');
    assert.deepEqual([calls, exitCodes], [[], []]);
  });

  test('exits for a manual restart when the build system itself changes', (t) => {
    const { watchers, exitCodes, output } = start(t);
    const buildWatcher = watchers.get(`${projectRoot}/build/`);
    buildWatcher?.emit('change', '/x/briananders.com/build/.DS_Store');
    assert.equal(exitCodes.length, 0);
    ['change', 'add', 'unlink', 'addDir', 'unlinkDir'].forEach((event) => {
      buildWatcher?.emit(event, '/x/briananders.com/build/a.ts');
    });
    assert.equal(exitCodes.length, 5);
    assert.match(output.log[0], /Build file modified: \/build\/a\.ts/);

    watchers.get('/site/briananders.com/index.ts')?.emit('change', '/x/briananders.com/index.ts');
    assert.equal(exitCodes.length, 6);
  });

  test('regenerates redirects when the dictionary changes', (t) => {
    const { watchers, calls } = start(t);
    watchers.get('/site/briananders.com/redirects.txt')?.emit('change');
    assert.deepEqual(calls.map(([name]) => name), ['generateRedirects']);
  });

  test('announces the preview once, after scripts, styles, templates and images are all ready', (t) => {
    const { configs } = start(t);
    const { buildEvents, completionFlags } = configs;
    let announcements = 0;
    buildEvents.on(BUILD_EVENTS.previewReady, () => { announcements += 1; });
    buildEvents.emit(BUILD_EVENTS.jsMoved);
    buildEvents.emit(BUILD_EVENTS.imagesMoved);
    buildEvents.emit(BUILD_EVENTS.stylesMoved);
    assert.equal(completionFlags.PREVIEW_READY, false);
    buildEvents.emit(BUILD_EVENTS.templatesMoved);
    buildEvents.emit(BUILD_EVENTS.templatesMoved);
    assert.equal(completionFlags.PREVIEW_READY, true);
    assert.equal(announcements, 1);
  });
});
