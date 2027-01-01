import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface GoldenStep {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface GoldenWorkflow {
  on: {
    push: { branches: string[] };
    workflow_run: { workflows: string[]; types: string[] };
  };
  env: Record<string, string>;
  permissions: Record<string, string>;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, { steps: GoldenStep[] }>;
}

const require = createRequire(import.meta.url);
const matter: typeof import('gray-matter') = require('gray-matter');

const workflowsDir = path.resolve(process.cwd(), '.github', 'workflows');

/**
 * Parses a workflow file with gray-matter's YAML engine.
 */
function readWorkflow(fileName: string): Record<string, unknown> {
  const yaml = readFileSync(path.join(workflowsDir, fileName), 'utf8');
  return matter(`---\n${yaml}\n---\n`).data;
}

/**
 * Finds a step of the golden workflow by name.
 */
function findStep(workflow: GoldenWorkflow, name: string): GoldenStep {
  const step = workflow.jobs['golden-build'].steps.find((candidate) => candidate.name === name);
  assert.ok(step, `golden-build.yml must have a "${name}" step`);
  return step;
}

describe('golden-build.yml', () => {
  let workflow: GoldenWorkflow;
  let tmpDir: string;
  let upstream: string;
  let clone: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    workflow = readWorkflow('golden-build.yml') as unknown as GoldenWorkflow;
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'golden-workflow-test-'));
    upstream = path.join(tmpDir, 'upstream.git');
    clone = path.join(tmpDir, 'clone');

    // The suite can run inside a git hook, whose GIT_* variables would point
    // these fixture commands at the real repository.
    env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', BRANCH: 'staging' });

    git(tmpDir, 'init', '--bare', '-b', 'staging', upstream);
    createClone(clone);
    mkdirSync(path.join(clone, 'golden'));
    writeFileSync(path.join(clone, 'golden', 'index.html'), 'old');
    writeFileSync(path.join(clone, 'golden', 'removed.html'), 'old');
    writeFileSync(path.join(clone, 'source.txt'), 'old');
    git(clone, 'add', '-A');
    git(clone, 'commit', '-m', 'first');
    git(clone, 'push', 'origin', 'staging');
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  /**
   * Runs git, fails the test on an error, and returns trimmed stdout.
   */
  function git(cwd: string, ...args: string[]): string {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stderr}`);
    return result.stdout.trim();
  }

  /**
   * Clones the upstream fixture with a commit identity configured.
   */
  function createClone(target: string): void {
    git(tmpDir, 'clone', upstream, target);
    git(target, 'config', 'user.name', 'Test');
    git(target, 'config', 'user.email', 'test@example.com');
  }

  /**
   * Runs the workflow's commit script the way GitHub's default shell does.
   */
  function runCommitStep(): SpawnSyncReturns<string> {
    const script = findStep(workflow, 'Commit golden build').run;
    assert.ok(script);
    return spawnSync('bash', ['-e', '-c', script], { cwd: clone, env, encoding: 'utf8' });
  }

  test('runs for every commit reaching staging or main, including synced merges', () => {
    assert.deepEqual(workflow.on.push.branches.slice().sort(), ['main', 'staging']);
    const syncName = readWorkflow('sync-staging.yml').name;
    assert.deepEqual(workflow.on.workflow_run, { workflows: [syncName], types: ['completed'] });
    assert.match(workflow.env.BRANCH, /workflow_run' && 'staging' \|\| github\.ref_name/);
    assert.equal(findStep(workflow, 'Checkout').with?.ref, '${{ env.BRANCH }}');
  });

  test('can push, never cancels mid-push, and builds before committing', () => {
    assert.equal(workflow.permissions.contents, 'write');
    assert.equal(workflow.concurrency['cancel-in-progress'], false);
    const names = workflow.jobs['golden-build'].steps.map((step) => step.name);
    assert.equal(findStep(workflow, 'Build golden').run, 'npm run build:golden');
    assert.ok(names.indexOf('Build golden') < names.indexOf('Commit golden build'));
  });

  test('keeps the pre-commit hook but steers it to the Node from setup-node', () => {
    const step = findStep(workflow, 'Commit golden build');
    assert.match(String(step.env?.NVM_DIR), /no-nvm$/);
    assert.doesNotMatch(String(step.run), /--no-verify|hooksPath/);
  });

  test('an unchanged golden build makes no commit', () => {
    const before = git(upstream, 'rev-parse', 'staging');
    const result = runCommitStep();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /up to date/);
    assert.equal(git(clone, 'rev-parse', 'HEAD'), before);
    assert.equal(git(upstream, 'rev-parse', 'staging'), before);
  });

  test('edited, added and deleted golden files are pushed without touching other files', () => {
    writeFileSync(path.join(clone, 'golden', 'index.html'), 'new');
    writeFileSync(path.join(clone, 'golden', 'added.html'), 'new');
    rmSync(path.join(clone, 'golden', 'removed.html'));
    writeFileSync(path.join(clone, 'source.txt'), 'new');

    const result = runCommitStep();
    assert.equal(result.status, 0, result.stderr);
    const changed = git(upstream, 'show', '--name-status', '--format=', 'staging').split('\n').sort();
    assert.deepEqual(changed, ['A\tgolden/added.html', 'D\tgolden/removed.html', 'M\tgolden/index.html']);
  });

  test('yields to a newer commit that landed during the build', () => {
    const other = path.join(tmpDir, 'other');
    createClone(other);
    git(other, 'commit', '--allow-empty', '-m', 'newer');
    git(other, 'push', 'origin', 'staging');
    const newer = git(upstream, 'rev-parse', 'staging');

    writeFileSync(path.join(clone, 'golden', 'index.html'), 'new');
    const result = runCommitStep();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /::notice::/);
    assert.equal(git(upstream, 'rev-parse', 'staging'), newer);
  });

  test('fails when the push is refused and the branch has not moved', () => {
    const before = git(upstream, 'rev-parse', 'staging');
    const refusal = path.join(upstream, 'hooks', 'pre-receive');
    mkdirSync(path.dirname(refusal), { recursive: true });
    writeFileSync(refusal, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.ok(existsSync(refusal));

    writeFileSync(path.join(clone, 'golden', 'index.html'), 'new');
    assert.notEqual(runCommitStep().status, 0);
    assert.equal(git(upstream, 'rev-parse', 'staging'), before);
  });
});
