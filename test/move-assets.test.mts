import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync
} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, loadScript, makeTempDir, projectRoot
} from './helpers/script-runner.mts';

const require = createRequire(import.meta.url);
require('colors');

interface Directories {
  src: string;
  package: string;
  build: string;
}

type MoveOne = (
  file: string,
  configs: { dir: Directories; debug?: boolean },
  callback?: () => void,
) => Promise<void>;

interface MoveAssetsModule {
  moveAssets: (configs: Record<string, unknown>) => Promise<void>;
  moveOneImage: MoveOne;
  moveOneVideo: MoveOne;
  moveOneTxtFile: MoveOne;
  moveOneDownload: MoveOne;
}

const png = await sharp({
  create: {
    width: 16, height: 16, channels: 4, background: '#336699',
  },
}).png().toBuffer();

interface Site {
  assets: MoveAssetsModule;
  dir: Directories;
  output: ConsoleOutput;
  /** Moves one source file and reports how often the callback ran. */
  move: (mover: keyof MoveAssetsModule, file: string, debug?: boolean) => Promise<number>;
  /** Lists a folder in the output, or nothing if it doesn't exist. */
  packaged: (folder: string) => string[];
}

/** Creates a temporary site with the given source files. */
function makeSite(t: TestContext, files: Record<string, string | Buffer>): Site {
  const root = makeTempDir(t, Object.fromEntries(
    Object.entries(files).map(([name, content]) => [`src/${name}`, content]),
  ));
  const dir = { src: `${root}/src/`, package: `${root}/package/`, build: `${projectRoot}/build/` };
  mkdirSync(dir.src, { recursive: true });
  // The module keeps a reference to console.log, so it has to load after the capture starts.
  const output = captureConsole(t);
  const assets = loadScript(t, 'build/move-assets.ts') as MoveAssetsModule;
  return {
    assets,
    dir,
    output,
    move: async (mover, file, debug = false) => {
      let callbacks = 0;
      await (assets[mover] as MoveOne)(`${dir.src}${file}`, { dir, debug }, () => { callbacks += 1; });
      return callbacks;
    },
    packaged: (folder) => {
      const directory = path.join(dir.package, folder);
      if (!existsSync(directory)) return [];
      return readdirSync(directory).sort();
    },
  };
}

describe('moving files that are copied unchanged', () => {
  const kinds: Array<['moveOneVideo' | 'moveOneTxtFile' | 'moveOneDownload', string, string]> = [
    ['moveOneVideo', 'videos/posts', 'clip.mp4'],
    ['moveOneTxtFile', 'data', 'words.json'],
    ['moveOneDownload', 'downloads', 'songs.zip']
  ];

  kinds.forEach(([mover, folder, name]) => {
    test(`${mover} copies a file, then removes the copy once the source is deleted`, async (t) => {
      const file = `${folder}/${name}`;
      const { dir, move, packaged } = makeSite(t, { [file]: 'content' });
      assert.equal(await move(mover, file), 1);
      assert.equal(readFileSync(`${dir.package}${file}`, 'utf8'), 'content');

      rmSync(`${dir.src}${file}`);
      assert.equal(await move(mover, file), 1);
      assert.deepEqual(packaged(folder), []);
    });

    test(`${mover} skips a folder and logs a file only in debug mode`, async (t) => {
      const { output, move, packaged } = makeSite(t, { [`${folder}/${name}`]: 'content' });
      assert.equal(await move(mover, folder), 1);
      assert.deepEqual(packaged(folder), []);

      output.log.length = 0;
      await move(mover, `${folder}/${name}`);
      assert.equal(output.log.length, 0);
      await move(mover, `${folder}/${name}`, true);
      assert.ok(output.log[0].includes(`${mover}(`));
    });
  });
});

describe('moving images', () => {
  test('gives a PNG WebP and AVIF siblings, and removes all of them with the source', async (t) => {
    const { dir, move, packaged } = makeSite(t, { 'images/a.png': png });
    assert.equal(await move('moveOneImage', 'images/a.png', true), 1);
    assert.deepEqual(packaged('images'), ['a.avif', 'a.png', 'a.webp']);
    assert.deepEqual(readdirSync(`${dir.src}images`).sort(), ['a.avif', 'a.png', 'avif-manifest.json']);

    rmSync(`${dir.src}images/a.png`);
    assert.equal(await move('moveOneImage', 'images/a.png'), 1);
    assert.deepEqual(packaged('images'), []);
    assert.deepEqual(readdirSync(`${dir.src}images`), ['avif-manifest.json'], 'its generated AVIF goes too');
    assert.equal(readFileSync(`${dir.src}images/avif-manifest.json`, 'utf8'), '{}\n');
  });

  test('keeps the shared WebP and AVIF when another source of the same image remains', async (t) => {
    const jpeg = await sharp(png).jpeg().toBuffer();
    const { dir, move, packaged } = makeSite(t, { 'images/a.jpg': jpeg, 'images/a.png': png });
    await move('moveOneImage', 'images/a.jpg');
    assert.equal(await move('moveOneImage', 'images/a.png'), 1);
    rmSync(`${dir.src}images/a.png`);
    await move('moveOneImage', 'images/a.png');
    assert.deepEqual(packaged('images'), ['a.avif', 'a.jpg', 'a.webp']);
  });

  test('the original format owns the WebP and AVIF even when they are supplied', async (t) => {
    const { move, packaged } = makeSite(t, { 'images/a.png': png, 'images/a.webp': 'webp', 'images/a.avif': 'avif' });
    assert.equal(await move('moveOneImage', 'images/a.webp'), 1);
    assert.equal(await move('moveOneImage', 'images/a.avif'), 1);
    assert.deepEqual(packaged('images'), []);
  });

  test('leaves a generated AVIF to the source it came from', async (t) => {
    const { move, packaged } = makeSite(t, {
      'images/a.webp': await sharp(png).webp().toBuffer(),
      'images/a.avif': 'generated',
      'images/avif-manifest.json': JSON.stringify({ 'a.avif': { source: 'a.webp', sha256: 'x' } }),
    });
    assert.equal(await move('moveOneImage', 'images/a.avif'), 1);
    assert.equal(await move('moveOneImage', 'images/avif-manifest.json'), 1);
    assert.deepEqual(packaged('images'), []);
  });

  test('a supplied AVIF with no other source is copied and gets a WebP', async (t) => {
    const avif = await sharp(png).avif().toBuffer();
    const { dir, move, packaged } = makeSite(t, { 'images/a.avif': avif });
    await move('moveOneImage', 'images/a.avif');
    assert.deepEqual(packaged('images'), ['a.avif', 'a.webp']);
    assert.deepEqual(readFileSync(`${dir.package}images/a.avif`), avif);
  });

  test('optimizes an SVG, then removes it once the source is deleted', async (t) => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><!-- note --><rect width="4" height="4"/></svg>';
    const { dir, move, packaged } = makeSite(t, { 'images/icons/a.svg': svg });
    assert.equal(await move('moveOneImage', 'images/icons/a.svg'), 1);
    const optimized = readFileSync(`${dir.package}images/icons/a.svg`, 'utf8');
    assert.ok(optimized.startsWith('<svg') && !optimized.includes('note'));

    rmSync(`${dir.src}images/icons/a.svg`);
    assert.equal(await move('moveOneImage', 'images/icons/a.svg'), 1);
    assert.deepEqual(packaged('images/icons'), []);
  });

  test('skips folders and copies formats it does not convert', async (t) => {
    const { move, packaged } = makeSite(t, { 'images/posts/a.gif': 'gif' });
    assert.equal(await move('moveOneImage', 'images/posts'), 1);
    assert.deepEqual(packaged('images'), []);
    assert.equal(await move('moveOneImage', 'images/posts/a.gif'), 1);
    assert.deepEqual(packaged('images/posts'), ['a.gif']);
  });
});

test('moveAssets moves every kind of asset, makes the favicon and announces each stage', async (t) => {
  const BUILD_EVENTS: Record<string, string> = require('../build/constants/build-events.ts');
  const { assets, dir, packaged } = makeSite(t, {
    'images/favicon_base.png': png,
    'videos/a.webm': 'video',
    'robots.txt': 'robots',
    'downloads/nested/a.zip': 'zip',
    'data/ignored.json': '{}',
  });
  const buildEvents = new EventEmitter();
  const completionFlags: Record<string, boolean> = {};
  const announced: string[] = [];
  ['imagesMoved', 'videosMoved', 'assetsMoved'].forEach((name) => {
    buildEvents.on(BUILD_EVENTS[name], () => announced.push(name));
  });

  await assets.moveAssets({
    dir, buildEvents, completionFlags, BUILD_EVENTS,
  });
  assert.deepEqual(packaged(''), ['downloads', 'favicon.ico', 'images', 'robots.txt', 'videos']);
  assert.deepEqual(packaged('downloads/nested'), ['a.zip']);
  assert.deepEqual(packaged('videos'), ['a.webm']);
  // An ICO file starts with a reserved zero word followed by type 1.
  assert.equal(readFileSync(`${dir.package}favicon.ico`).readUInt32LE(0), 0x00010000);
  assert.deepEqual(announced.slice().sort(), ['assetsMoved', 'imagesMoved', 'videosMoved']);
  assert.equal(announced.at(-1), 'assetsMoved', 'templates wait for this one, so it comes last');
  assert.deepEqual(completionFlags, {
    ASSETS_ARE_MOVED: true, IMAGES_ARE_MOVED: true, VIDEOS_ARE_MOVED: true, FAVICON_ICO: true,
  });
});
