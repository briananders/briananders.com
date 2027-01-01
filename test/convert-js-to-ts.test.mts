import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ConversionAction } from '../bin/convert-js-to-ts.ts';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, loadScript, makeTempDir, projectRoot
} from './helpers/script-runner.mts';

interface ConverterModule {
  computeTargetAction: (rootDir: string, sourcePath: string) => ConversionAction;
  findLegacyJsFiles: (rootDir: string) => string[];
  rewriteRelativeSpecifiers: (sourceCode: string, targetPath: string, knownTargets: Set<string>) => string;
}

/** Runs the converter's CLI on a temporary repo in place of this one. */
function runCli(t: TestContext, files: Record<string, string>, argv: string[] = []): {
  root: string; output: ConsoleOutput; exitCodes: Array<number | undefined>;
} {
  const root = makeTempDir(t, files);
  const binDir = path.join(projectRoot, 'bin');
  const { resolve } = path;
  // The CLI finds its repo with path.resolve(__dirname, '..'), so answer that call with the temporary one.
  t.mock.method(path, 'resolve', (...segments: string[]) => {
    if (segments.length === 2 && segments[0] === binDir && segments[1] === '..') return root;
    return resolve(...segments);
  });
  const output = captureConsole(t);
  const exitCodes = captureExit(t);
  loadScript(t, 'bin/convert-js-to-ts.ts', { argv, asMain: true });
  return { root, output, exitCodes };
}

describe('convert-js CLI', () => {
  const legacy = {
    'src/js/foo.js': "require('./bar');\n",
    'src/js/bar.js': '',
    'build/clash.js': 'old',
    'build/clash.ts': 'new',
  };

  test('converts files and lists what it did and what needs a manual merge', (t) => {
    const { root, output, exitCodes } = runCli(t, legacy);
    assert.equal(readFileSync(path.join(root, 'src/ts/foo.ts'), 'utf8'), "require('./bar.ts');\n");
    assert.deepEqual(output.log.slice(0, 3), [
      'Converted 2 legacy JavaScript file(s) to TypeScript:',
      '  src/js/bar.js -> src/ts/bar.ts',
      '  src/js/foo.js -> src/ts/foo.ts'
    ]);
    assert.equal(output.warn[1], '  build/clash.js');
    assert.equal(readFileSync(path.join(root, 'build/clash.ts'), 'utf8'), 'new');
    assert.deepEqual(exitCodes, []);
  });

  test('--check exits 1 and lists legacy files without converting them', (t) => {
    const { root, output, exitCodes } = runCli(t, legacy, ['--check']);
    assert.deepEqual(exitCodes, [1]);
    assert.deepEqual(output.error.slice(1), [
      '  src/js/bar.js -> src/ts/bar.ts',
      '  src/js/foo.js -> src/ts/foo.ts',
      '  build/clash.js (target .ts already exists — resolve manually)'
    ]);
    assert.equal(existsSync(path.join(root, 'src/js/foo.js')), true);
    assert.equal(existsSync(path.join(root, 'src/ts')), false);
  });

  test('says nothing when every file is already TypeScript', (t) => {
    const files = { 'build/a.ts': '', 'eslint.config.mjs': '', 'README.md': '' };
    const converted = runCli(t, files);
    assert.deepEqual([converted.output.log, converted.output.warn], [[], []]);
    t.mock.restoreAll();
    const checked = runCli(t, files, ['--check']);
    assert.deepEqual([checked.output.error, checked.exitCodes], [[], []]);
  });
});

describe('legacy file detection', () => {
  test('skips hidden files and only treats .mjs as legacy under test/', (t) => {
    const root = makeTempDir(t, {
      'tool.js': '',
      'tool.mjs': '',
      'test/a.test.mjs': '',
      'build/b.mjs': '',
      'bin/.hidden.js': '',
      'src/js/data.json': '',
    });
    const { findLegacyJsFiles } = loadScript(t, 'bin/convert-js-to-ts.ts') as ConverterModule;
    assert.deepEqual(
      findLegacyJsFiles(root).map((file) => path.relative(root, file)),
      ['src/js/data.json', 'test/a.test.mjs', 'tool.js'],
    );
    assert.deepEqual(findLegacyJsFiles(path.join(root, 'absent')), []);
  });

  test('moves assets under src/js without changing their extension', (t) => {
    const { computeTargetAction } = loadScript(t, 'bin/convert-js-to-ts.ts') as ConverterModule;
    assert.deepEqual(computeTargetAction('/repo', '/repo/src/js/data.json'), {
      sourcePath: '/repo/src/js/data.json', targetPath: '/repo/src/ts/data.json', isScript: false,
    });
  });
});

describe('import rewriting', () => {
  /** Rewrites one line of a script at `<root>/build/main.ts`. */
  function rewrite(t: TestContext, line: string): string {
    const root = makeTempDir(t, {
      'build/on-disk.ts': '', 'build/on-disk.test.ts': '', 'build/folder/index.ts': '',
    });
    const { rewriteRelativeSpecifiers } = loadScript(t, 'bin/convert-js-to-ts.ts') as ConverterModule;
    const known = new Set([path.join(root, 'build/converted.ts'), path.join(root, 'build/new-folder/index.ts')]);
    return rewriteRelativeSpecifiers(line, path.join(root, 'build/main.ts'), known);
  }

  const cases: Array<[string, string, string]> = [
    ['a default import', "import a from './a.js';", "import a from './a.ts';"],
    ['a side-effect import', "import './a.js';", "import './a.ts';"],
    ['a multi-line import', 'import {\n  a,\n  b\n} from "../a.js";', 'import {\n  a,\n  b\n} from "../a.ts";'],
    ['a re-export', "export { a } from './a.mjs';", "export { a } from './a.mts';"],
    ['a bare path to a file on disk', "require('./on-disk')", "require('./on-disk.ts')"],
    ['a bare path to a file converted in the same run', "require('./converted')", "require('./converted.ts')"],
    ['a folder on disk', "require('./folder')", "require('./folder/index.ts')"],
    ['a folder converted in the same run', "require('./new-folder')", "require('./new-folder/index.ts')"],
    ['a dynamic import', "await import('./a.js');", "await import('./a.ts');"],
    ['a dynamic import split over lines', 'import(\n  "./a.mjs"\n);', 'import(\n  "./a.mts"\n);'],
    ['a dynamic import with options', "import('./a.js', { with: {} })", "import('./a.ts', { with: {} })"],
    ['a dynamic import of a bare path', "import('./converted')", "import('./converted.ts')"],
    ['a bare path with a dot in its name', "require('./on-disk.test')", "require('./on-disk.test.ts')"],
    ['a path through src/js', "require('../src/js/a.js')", "require('../src/ts/a.ts')"]
  ];
  cases.forEach(([name, before, after]) => {
    test(`updates ${name}`, (t) => {
      assert.equal(rewrite(t, before), after);
    });
  });

  test('leaves packages, other file types and unresolved paths alone', (t) => {
    [
      "require('sharp')", "import('sharp')", 'import(name)', "require('./data.json')", "require('./gone.test')",
      "require('./nowhere')", "import x from 'pkg/file.js';"
    ]
      .forEach((line) => assert.equal(rewrite(t, line), line));
  });
});
