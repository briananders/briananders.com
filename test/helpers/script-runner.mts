import Module, { createRequire } from 'node:module';
import type { TestContext } from 'node:test';
import {
  mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { format, stripVTControlCharacters } from 'node:util';

/** Absolute path of the repository root. */
export const projectRoot = path.resolve(import.meta.dirname, '..', '..');

const requireFromRoot = createRequire(path.join(projectRoot, 'index.ts'));
const moduleLoader = Module as unknown as {
  _load: (file: string, parent: null, isMain: boolean) => unknown;
};
const mainModuleHolder = process as unknown as { mainModule?: unknown };

export interface ConsoleOutput {
  log: string[];
  warn: string[];
  error: string[];
}

export interface LoadOptions {
  /** CLI arguments the script sees after `node <script>`. */
  argv?: string[];
  /** Load the script as the entry point, so `require.main === module` is true. */
  asMain?: boolean;
}

/** Restores one `require.cache` entry to what it was before a test changed it. */
function restoreCacheEntry(file: string, previous: NodeJS.Module | undefined): void {
  if (previous) {
    requireFromRoot.cache[file] = previous;
    return;
  }
  delete requireFromRoot.cache[file];
}

/** Drops a module from the require cache for one test, so its next load runs it again. */
export function forgetModule(t: TestContext, id: string): void {
  const file = requireFromRoot.resolve(id);
  const previous = requireFromRoot.cache[file];
  t.after(() => restoreCacheEntry(file, previous));
  delete requireFromRoot.cache[file];
}

/**
 * Replaces modules (package names, or paths relative to the repo root) for one test.
 * Throws unless every replacement is what a script in the repo root would get, so a
 * test can never fall through to the real module.
 */
export function stubModules(t: TestContext, stubs: Record<string, unknown>): void {
  Object.entries(stubs).forEach(([id, exports]) => {
    forgetModule(t, id);
    const file = requireFromRoot.resolve(id);
    const stub = new Module(file);
    stub.filename = file;
    stub.loaded = true;
    stub.exports = exports;
    requireFromRoot.cache[file] = stub;
    if (requireFromRoot(id) !== exports) throw new Error(`The stub for ${id} is not installed`);
  });
}

/** Runs a repo script in this process with its own argv, returning what it exports. */
export function loadScript(t: TestContext, script: string, { argv = [], asMain = false }: LoadOptions = {}): unknown {
  const file = path.join(projectRoot, script);
  const previousArgv = process.argv;
  const previousMain = mainModuleHolder.mainModule;
  forgetModule(t, `./${script}`);
  process.argv = [process.execPath, file, ...argv];
  t.after(() => { process.argv = previousArgv; });
  try {
    return moduleLoader._load(file, null, asMain);
  } finally {
    mainModuleHolder.mainModule = previousMain;
  }
}

/** Sets environment variables for one test; `undefined` removes one. */
export function setEnv(t: TestContext, values: Record<string, string | undefined>): void {
  /** Assigns or deletes one variable, since assigning undefined would store "undefined". */
  const assign = (key: string, value: string | undefined): void => {
    if (value === undefined) {
      delete process.env[key];
      return;
    }
    process.env[key] = value;
  };
  Object.entries(values).forEach(([key, value]) => {
    const previous = process.env[key];
    t.after(() => assign(key, previous));
    assign(key, value);
  });
}

/** Records console output as formatted lines without color codes. Call before loading a script. */
export function captureConsole(t: TestContext): ConsoleOutput {
  const output: ConsoleOutput = { log: [], warn: [], error: [] };
  (['log', 'warn', 'error'] as const).forEach((level) => {
    t.mock.method(console, level, (...args: unknown[]) => {
      output[level].push(stripVTControlCharacters(format(...args)));
    });
  });
  return output;
}

/**
 * Records `process.exit` codes instead of exiting. A real exit stops the script, so
 * `stopOnFirst` throws from the first call for scripts that would otherwise carry on.
 */
export function captureExit(t: TestContext, { stopOnFirst = false } = {}): Array<number | undefined> {
  const codes: Array<number | undefined> = [];
  t.mock.method(process, 'exit', (code?: number) => {
    codes.push(code);
    if (stopOnFirst && codes.length === 1) throw new Error(`process.exit(${code})`);
  });
  return codes;
}

/** Yields to the event loop until `condition` holds, failing after five seconds. */
export async function until(condition: () => boolean, what: string): Promise<void> {
  // performance.now() keeps working when a test fakes Date.
  const deadline = performance.now() + 5000;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await new Promise((resolve) => { setImmediate(resolve); });
  }
}

/** Creates a temporary folder holding `files`, removed after the test. */
export function makeTempDir(t: TestContext, files: Record<string, string | Buffer> = {}): string {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'script-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  Object.entries(files).forEach(([name, content]) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  });
  return root;
}

/** Collects every server a script opens and closes them after the test. */
export function trackServers(t: TestContext): net.Server[] {
  const servers: net.Server[] = [];
  const { listen } = net.Server.prototype;
  t.mock.method(net.Server.prototype, 'listen', function trackedListen(this: net.Server, ...args: unknown[]) {
    servers.push(this);
    return Reflect.apply(listen, this, args);
  });
  t.after(() => Promise.all(servers.map((server) => new Promise((resolve) => { server.close(resolve); }))));
  return servers;
}

/** Returns the port a listening server was given. */
export function portOf(server: net.Server): number {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The server is not listening on a port');
  return address.port;
}
