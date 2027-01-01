import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, loadScript, makeTempDir, projectRoot, setEnv, stubModules, until
} from './helpers/script-runner.mts';

const require = createRequire(import.meta.url);
const matter: typeof import('gray-matter') = require('gray-matter');
const sass: typeof import('sass') = require('sass');

/** Runs the scaffolder with `--path=<pagePath>`, writing into a temporary src folder. */
function scaffold(t: TestContext, pagePath: string | undefined): { src: string; output: ConsoleOutput } {
  const src = `${makeTempDir(t)}/`;
  // npm exposes `--path=/x` to the script as npm_config_path.
  setEnv(t, { npm_config_path: pagePath });
  stubModules(t, { './build/constants/directories.ts': () => ({ src }) });
  const output = captureConsole(t);
  loadScript(t, 'scaffold.ts');
  return { src, output };
}

describe('page scaffolder', () => {
  test('creates a template, stylesheet and script that refer to each other', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 2, 9, 23, 59) });
    const { src, output } = scaffold(t, '/posts/my-new-post');
    await until(() => output.log.filter((line) => line.endsWith('successfully created')).length === 3, 'files exist');

    const { data } = matter(readFileSync(path.join(src, 'templates/posts/my-new-post.ejs'), 'utf8'));
    assert.deepEqual(data.scripts, ['posts/my-new-post']);
    assert.deepEqual(data.styles, ['main', 'posts/my-new-post']);
    assert.deepEqual(data.pageClasses, ['posts my-new-post']);
    assert.equal(data.layout, 'base');
    assert.equal(new Date(data.date).toISOString(), '2026-03-09T00:00:00.000Z');
    assert.equal(data.ogImage.selector, 'main');

    const styles = readFileSync(path.join(src, 'styles/posts/my-new-post.scss'), 'utf8');
    assert.match(styles, /^\.posts\.my-new-post \{/m, 'the selector matches the page classes');

    const script = readFileSync(path.join(src, 'ts/posts/my-new-post.ts'), 'utf8');
    assert.match(script, /require\('\.\.\/_modules\/document-ready\.ts'\)/);
    assert.match(script, /ready\.document\(/);
  });

  const modulePaths: Array<[string, string]> = [
    ['/test', './_modules/document-ready.ts'],
    ['/posts/a', '../_modules/document-ready.ts'],
    ['/posts/a/b', '../../_modules/document-ready.ts']
  ];
  modulePaths.forEach(([pagePath, modulePath]) => {
    test(`the script for ${pagePath} requires ${modulePath}`, async (t) => {
      const { src, output } = scaffold(t, pagePath);
      await until(() => output.log.filter((line) => line.endsWith('successfully created')).length === 3, 'files exist');
      const script = readFileSync(path.join(src, `ts${pagePath}.ts`), 'utf8');
      assert.equal(/require\('(.+)'\)/.exec(script)?.[1], modulePath);
    });
  });

  test('tells the author how to capture the preview image for this page', async (t) => {
    const { src, output } = scaffold(t, '/posts/other');
    await until(() => output.log.filter((line) => line.endsWith('successfully created')).length === 3, 'files exist');
    const template = readFileSync(path.join(src, 'templates/posts/other.ejs'), 'utf8');
    assert.match(template, /npm run og-images -- \/posts\/other\//);
  });

  test('the stylesheet compiles without Sass warnings and can use the design system', async (t) => {
    const { src, output } = scaffold(t, '/posts/styled');
    await until(() => output.log.filter((line) => line.endsWith('successfully created')).length === 3, 'files exist');
    const styles = readFileSync(path.join(src, 'styles/posts/styled.scss'), 'utf8');

    const warnings: string[] = [];
    // An author's first rule: design system names must work without a namespace.
    const { css } = sass.compileString(styles.replace('{\n\n}', '{\n  padding: space(2);\n}'), {
      loadPaths: [path.join(projectRoot, 'src/styles'), path.join(projectRoot, 'node_modules')],
      logger: { warn: (message) => { warnings.push(message); } },
    });
    assert.deepEqual(warnings, []);
    assert.match(css, /\.posts\.styled \{\s+padding: (?!space)/);
  });

  test('without a path it explains the argument and creates nothing', (t) => {
    const { src, output } = scaffold(t, undefined);
    assert.match(output.error[0], /Path argument required! Example: --path=\/test/);
    assert.equal(existsSync(src), true);
    assert.deepEqual(readdirSync(src), []);
  });
});
