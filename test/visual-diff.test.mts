import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, loadScript, projectRoot, until
} from './helpers/script-runner.mts';

const WORKTREE = path.join(os.tmpdir(), 'briananders-visual-diff-worktree');
const REMOVE_WORKTREE = `git worktree remove --force "${WORKTREE}"`;

interface Command {
  text: string;
  cwd?: string;
}

interface FakeMachine {
  branch?: string;
  /** Paths that exist before the run. */
  existing?: string[];
  /** Files the base branch checks out into the worktree. */
  baseFiles?: string[];
  /** Fails the first command containing this text. */
  failOn?: string;
  /** How many connection attempts each run refuses before a port answers. */
  refusals?: number;
}

interface DiffRun {
  commands: Command[];
  servers: Array<{ dir: string; port: string; killed: boolean }>;
  symlinks: Array<[string, string]>;
  /** Streams the script forwards each server's output to. */
  forwardedTo: unknown[];
  connections: number[];
  output: ConsoleOutput;
  exitCodes: Array<number | undefined>;
}

/** Runs visual-diff.ts with every command, process, socket and file check faked. */
function startDiff(t: TestContext, argv: string[], {
  branch = 'feature', existing = [], baseFiles = ['index.ts'], failOn, refusals = 0,
}: FakeMachine = {}): DiffRun {
  const present = new Set(existing);
  const run: DiffRun = {
    commands: [],
    servers: [],
    symlinks: [],
    forwardedTo: [],
    connections: [],
    output: captureConsole(t),
    exitCodes: captureExit(t, { stopOnFirst: branch === 'main' }),
  };
  let refusalsLeft = refusals;

  t.mock.method(childProcess, 'execSync', (text: string, options: { cwd?: string }) => {
    run.commands.push({ text, cwd: options.cwd });
    if (failOn && text.includes(failOn)) throw new Error(`Command failed: ${text}`);
    if (text.startsWith('git rev-parse')) return Buffer.from(`${branch}\n`);
    if (text.startsWith('git worktree add')) {
      present.add(WORKTREE);
      baseFiles.forEach((file) => present.add(path.join(WORKTREE, file)));
    }
    if (text === REMOVE_WORKTREE) present.delete(WORKTREE);
    return Buffer.from('');
  });
  t.mock.method(childProcess, 'spawn', (_node: string, [, dir, port]: string[]) => {
    const server = { dir, port, killed: false };
    run.servers.push(server);
    const stream = { pipe: (target: unknown) => { run.forwardedTo.push(target); } };
    return {
      stdout: stream,
      stderr: stream,
      kill: () => { server.killed = true; },
    };
  });
  t.mock.method(net, 'createConnection', (port: number) => {
    run.connections.push(port);
    const socket = Object.assign(new EventEmitter(), { destroy: () => {} });
    let event = 'connect';
    if (refusalsLeft > 0) {
      refusalsLeft -= 1;
      event = 'error';
    }
    setImmediate(() => socket.emit(event, new Error('ECONNREFUSED')));
    return socket;
  });
  t.mock.method(fs, 'existsSync', (file: string) => present.has(file));
  t.mock.method(fs, 'symlinkSync', (target: string, link: string) => { run.symlinks.push([target, link]); });

  // The script destructures execSync and spawn as it loads, so prove the fakes are in
  // place first: the real ones would run git and full builds.
  assert.equal(childProcess.execSync('git rev-parse', {}).toString().trim(), branch);
  run.commands.length = 0;

  loadScript(t, 'bin/visual-diff.ts', { argv });
  return run;
}

/** Waits for the last comparison command or an exit. */
async function finish(run: DiffRun): Promise<void> {
  await until(
    () => run.exitCodes.length > 0 || run.commands.some(({ text }) => text.startsWith('node compare.js')),
    'the comparison ends',
  );
}

describe('visual diff', () => {
  test('builds and captures both branches, compares them, and removes the worktree', async (t) => {
    const run = startDiff(t, []);
    await finish(run);
    const visualDiffs = path.join(projectRoot, 'visual-diffs');
    const shots = path.join(visualDiffs, 'test', 'screenshots');

    assert.deepEqual(run.commands.slice(1), [
      { text: 'npm run build:golden', cwd: projectRoot },
      { text: `node capture.js --domain=http://localhost:3001 --output="${shots}/branch"`, cwd: visualDiffs },
      { text: `git worktree add "${WORKTREE}" main`, cwd: projectRoot },
      { text: 'NODE_ENV=production node index.ts --golden', cwd: WORKTREE },
      { text: `node capture.js --domain=http://localhost:3002 --output="${shots}/base"`, cwd: visualDiffs },
      {
        text: `node compare.js --baseline="${shots}/base" --test="${shots}/branch" --output="${shots}/diff"`,
        cwd: visualDiffs,
      },
      { text: REMOVE_WORKTREE, cwd: projectRoot }
    ]);
    assert.deepEqual(run.servers, [
      { dir: path.join(projectRoot, 'golden'), port: '3001', killed: true },
      { dir: path.join(WORKTREE, 'golden'), port: '3002', killed: true }
    ]);
    assert.ok(run.forwardedTo[0] === process.stdout && run.forwardedTo[1] === process.stderr);
    assert.deepEqual(run.symlinks, [[path.join(projectRoot, 'node_modules'), path.join(WORKTREE, 'node_modules')]]);
    assert.deepEqual(run.exitCodes, []);
  });

  test('compares against the branch named by --base', async (t) => {
    const run = startDiff(t, ['--base=staging', 'ignored']);
    await finish(run);
    assert.ok(run.output.log.some((line) => line.includes('"feature"  vs  "staging"')));
    assert.ok(run.commands.some(({ text }) => text === `git worktree add "${WORKTREE}" staging`));
  });

  test('replaces a worktree left over from an interrupted run', async (t) => {
    const run = startDiff(t, [], { existing: [WORKTREE] });
    await finish(run);
    const texts = run.commands.map(({ text }) => text);
    assert.ok(texts.indexOf(REMOVE_WORKTREE) < texts.findIndex((text) => text.startsWith('git worktree add')));
    assert.equal(texts.filter((text) => text === REMOVE_WORKTREE).length, 2);
  });

  test('builds an older JavaScript base with index.js and keeps node_modules it already has', async (t) => {
    const run = startDiff(t, [], { baseFiles: ['index.js', 'node_modules'] });
    await finish(run);
    assert.ok(run.commands.some(({ text }) => text === 'NODE_ENV=production node index.js --golden'));
    assert.deepEqual(run.symlinks, []);
  });

  test('refuses to compare a branch with itself before building anything', async (t) => {
    const run = startDiff(t, [], { branch: 'main' });
    await until(() => run.exitCodes.length > 0, 'the script exits');
    assert.equal(run.exitCodes[0], 1);
    assert.match(run.output.error[0], /Already on "main"/);
    assert.equal(run.commands.length, 1, 'only the branch lookup ran');
  });

  test('a failed capture stops the server, removes the worktree and exits 1', async (t) => {
    const run = startDiff(t, [], { failOn: '--domain=http://localhost:3002' });
    await finish(run);
    assert.deepEqual(run.exitCodes, [1]);
    assert.ok(run.servers.every(({ killed }) => killed));
    assert.equal(run.commands.at(-1)?.text, REMOVE_WORKTREE);
    assert.match(run.output.error[0], /Failed: Command failed: node capture\.js/);
  });

  test('retries a port every half second until the server answers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const setTimeoutSpy = t.mock.method(globalThis, 'setTimeout');
    const run = startDiff(t, [], { refusals: 2 });
    await until(() => setTimeoutSpy.mock.callCount() === 1, 'the first attempt is refused');
    t.mock.timers.tick(499);
    assert.equal(run.connections.length, 1);
    t.mock.timers.tick(1);
    await until(() => setTimeoutSpy.mock.callCount() === 2, 'the second attempt is refused');
    t.mock.timers.tick(500);
    await finish(run);
    assert.deepEqual(run.connections, [3001, 3001, 3001, 3002]);
    assert.deepEqual(run.exitCodes, []);
  });

  test('gives up on a server that never answers within a minute', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const setTimeoutSpy = t.mock.method(globalThis, 'setTimeout');
    const run = startDiff(t, [], { refusals: Infinity });
    await until(() => setTimeoutSpy.mock.callCount() === 1, 'the first attempt is refused');
    t.mock.timers.tick(60001);
    await finish(run);
    assert.deepEqual(run.exitCodes, [1]);
    assert.match(run.output.error[0], /Timed out waiting for port 3001/);
    assert.equal(run.servers[0].killed, true);
    assert.ok(run.commands.every(({ text }) => !text.startsWith('git worktree')), 'no worktree was made to clean up');
  });
});
