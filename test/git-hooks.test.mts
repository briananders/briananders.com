import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const coverageReporter: (source: Iterable<unknown>) => AsyncGenerator<string> = require('../bin/coverage-reporter.ts');

const projectRoot = path.resolve(process.cwd());
const hooksDir = path.join(projectRoot, '.githooks');
const COVERAGE_LINE = 'Test coverage: 50.37% of lines (1 of 2)';

// Stands in for npm: records each call, then fails if the script is named in FAIL_SCRIPT.
const NPM_STUB = `#!/bin/sh
for script in "$@"; do :; done
echo "$script" >> "$NPM_CALLS"
echo "output from $script"
if [ "$script" = "test:coverage" ] && [ -z "$NO_COVERAGE" ]; then echo "${COVERAGE_LINE}"; fi
if [ "$script" = "build:golden" ] && [ -n "$GOLDEN_OUTPUT" ]; then
  mkdir -p golden && echo "$GOLDEN_OUTPUT" > golden/index.html
fi
if [ "$script" = "$FAIL_SCRIPT" ]; then exit 1; fi
`;

/**
 * Collects everything the coverage reporter prints for a list of test events.
 */
async function reportFor(events: unknown[]): Promise<string> {
  let output = '';
  for await (const chunk of coverageReporter(events)) {
    output += chunk;
  }
  return output;
}

describe('coverage reporter', () => {
  test('prints one line with the repo-wide line percentage', async () => {
    const totals = { coveredLinePercent: 50.3698, coveredLineCount: 14437, totalLineCount: 28662 };
    const output = await reportFor([
      { type: 'test:pass', data: {} },
      { type: 'test:coverage', data: { summary: { totals } } }
    ]);
    assert.equal(output, '\nTest coverage: 50.37% of lines (14437 of 28662)\n');
  });

  test('prints nothing when no coverage was collected', async () => {
    assert.equal(await reportFor([{ type: 'test:pass', data: {} }]), '');
  });
});

describe('git hooks', () => {
  let tmpDir: string;
  let callsFile: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'git-hooks-test-'));
    callsFile = path.join(tmpDir, 'npm-calls');
    const stubDir = path.join(tmpDir, 'stubs');
    mkdirSync(stubDir);
    writeFileSync(path.join(stubDir, 'npm'), NPM_STUB, { mode: 0o755 });

    // This suite itself runs inside a hook, where git exports GIT_DIR and
    // GIT_INDEX_FILE. Inheriting them would point fixture commits at this repo.
    env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    Object.assign(env, {
      PATH: `${stubDir}${path.delimiter}${process.env.PATH}`,
      NPM_CALLS: callsFile,
      NVM_DIR: path.join(tmpDir, 'no-nvm'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  /**
   * Runs git in a fixture directory and returns its result without throwing.
   */
  function runGit(cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): SpawnSyncReturns<string> {
    return spawnSync('git', args, { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8' });
  }

  /**
   * Runs git and fails the test if the command fails.
   */
  function git(cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): string {
    const result = runGit(cwd, args, extraEnv);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${output}`);
    return output;
  }

  /**
   * Commits a new file without running hooks.
   */
  function commitFile(cwd: string, name: string): void {
    writeFileSync(path.join(cwd, name), name);
    git(cwd, ['add', name]);
    git(cwd, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', name]);
  }

  /**
   * Creates a repository with one commit that uses this repo's hooks.
   */
  function createRepo(): string {
    const repo = path.join(tmpDir, 'repo');
    git(tmpDir, ['init', '-b', 'main', repo]);
    commitFile(repo, 'first');
    git(repo, ['config', 'core.hooksPath', hooksDir]);
    return repo;
  }

  /**
   * Creates an upstream repository and a clone of it that uses this repo's hooks.
   */
  function createClone(): { upstream: string; clone: string } {
    const upstream = path.join(tmpDir, 'upstream');
    const clone = path.join(tmpDir, 'clone');
    git(tmpDir, ['init', '-b', 'main', upstream]);
    commitFile(upstream, 'first');
    git(tmpDir, ['clone', upstream, clone]);
    git(clone, ['config', 'core.hooksPath', hooksDir]);
    return { upstream, clone };
  }

  /**
   * Lists the npm scripts the hooks have run so far.
   */
  function npmCalls(): string[] {
    if (!existsSync(callsFile)) {
      return [];
    }
    return readFileSync(callsFile, 'utf8').trim().split('\n');
  }

  test('every hook is executable', () => {
    ['pre-commit', 'post-merge', 'post-rewrite'].forEach((hook) => {
      assert.doesNotThrow(() => accessSync(path.join(hooksDir, hook), constants.X_OK), hook);
    });
  });

  test('a commit passes when every check passes, and prints coverage', () => {
    const repo = createRepo();
    const output = git(repo, ['commit', '--allow-empty', '-m', 'second']);
    assert.deepEqual(npmCalls().slice().sort(), ['build', 'build:golden', 'lint', 'test:coverage']);
    assert.equal(npmCalls().at(-1), 'test:coverage', 'tests share package/ with the build, so they run after it');
    assert.ok(output.includes(COVERAGE_LINE), output);
    assert.equal(output.includes('output from'), false, 'passing checks stay quiet');
  });

  ['lint', 'build', 'build:golden', 'test:coverage'].forEach((script) => {
    test(`a failing ${script} blocks the commit and shows its output`, () => {
      const repo = createRepo();
      const before = git(repo, ['rev-parse', 'HEAD']);
      const result = runGit(repo, ['commit', '--allow-empty', '-m', 'second'], { FAIL_SCRIPT: script });
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes(`output from ${script}`), result.stderr);
      assert.ok(result.stderr.includes('Commit blocked'), result.stderr);
      assert.equal(git(repo, ['rev-parse', 'HEAD']), before);
    });
  });

  test('a commit includes the golden output its source produces', () => {
    const repo = createRepo();
    const output = git(repo, ['commit', '--allow-empty', '-m', 'second'], { GOLDEN_OUTPUT: 'new' });
    assert.ok(output.includes('staging golden/'), output);
    assert.equal(git(repo, ['show', 'HEAD:golden/index.html']).trim(), 'new');
    assert.equal(git(repo, ['status', '--porcelain']), '');
  });

  test('a commit says nothing about golden output that did not change', () => {
    const repo = createRepo();
    const output = git(repo, ['commit', '--allow-empty', '-m', 'second']);
    assert.equal(output.includes('staging golden/'), false, output);
  });

  test('a fast-forward pull prints coverage once', () => {
    const { upstream, clone } = createClone();
    commitFile(upstream, 'theirs');
    assert.ok(git(clone, ['pull', '--rebase']).includes(COVERAGE_LINE));
    assert.deepEqual(npmCalls(), ['test:coverage']);
  });

  test('a pull that rebases local commits prints coverage once', () => {
    const { upstream, clone } = createClone();
    commitFile(upstream, 'theirs');
    commitFile(clone, 'ours');
    assert.ok(git(clone, ['pull', '--rebase']).includes(COVERAGE_LINE));
    assert.deepEqual(npmCalls(), ['test:coverage']);
  });

  test('a pull still succeeds, with a warning, when the tests fail', () => {
    const { upstream, clone } = createClone();
    commitFile(upstream, 'theirs');
    const output = git(clone, ['pull', '--rebase'], { FAIL_SCRIPT: 'test:coverage' });
    assert.ok(output.includes('tests fail'), output);
    assert.ok(output.includes(COVERAGE_LINE), output);
  });

  test('a pull says so when no coverage figure was produced', () => {
    const { upstream, clone } = createClone();
    commitFile(upstream, 'theirs');
    const output = git(clone, ['pull', '--rebase'], { NO_COVERAGE: '1' });
    assert.ok(output.includes('Test coverage: unavailable'), output);
  });

  test('local merges, rebases and amends do not run the pull report', () => {
    const repo = createRepo();
    git(repo, ['checkout', '-b', 'topic']);
    commitFile(repo, 'topic-file');
    git(repo, ['checkout', 'main']);
    git(repo, ['merge', 'topic']);
    git(repo, ['checkout', '-b', 'other', 'HEAD~1']);
    commitFile(repo, 'other-file');
    git(repo, ['rebase', 'main']);
    git(repo, ['commit', '--amend', '--no-verify', '-m', 'amended']);
    assert.deepEqual(npmCalls(), []);
  });

  test('a missing nvm Node version blocks the commit', () => {
    const repo = createRepo();
    const nvmDir = path.join(tmpDir, 'nvm');
    mkdirSync(nvmDir);
    writeFileSync(path.join(nvmDir, 'nvm.sh'), 'nvm() { return 3; }\n');
    const result = runGit(repo, ['commit', '--allow-empty', '-m', 'second'], { NVM_DIR: nvmDir });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes('nvm install'), result.stderr);
    assert.deepEqual(npmCalls(), []);
  });
});
