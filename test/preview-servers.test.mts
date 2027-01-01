import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import type { ConsoleOutput } from './helpers/script-runner.mts';
import {
  captureConsole, captureExit, loadScript, makeTempDir, portOf, projectRoot, setEnv, stubModules, trackServers, until
} from './helpers/script-runner.mts';

interface PreviewRun {
  servers: net.Server[];
  output: ConsoleOutput;
  exitCodes: Array<number | undefined>;
}

/** Starts preview-production.ts on `port`, serving a temporary package folder. */
function startPreview(t: TestContext, port: string): PreviewRun {
  const packageDir = `${makeTempDir(t, { 'index.html': '<h1>home</h1>', 'about/index.html': '<h1>about</h1>' })}/`;
  setEnv(t, { PORT: port });
  stubModules(t, {
    './build/constants/directories.ts': () => ({ package: packageDir, build: `${projectRoot}/build/` }),
  });
  const servers = trackServers(t);
  const output = captureConsole(t);
  const exitCodes = captureExit(t);
  loadScript(t, 'preview-production.ts');
  return { servers, output, exitCodes };
}

describe('production preview server', () => {
  test('serves the built package and logs the port it was given', async (t) => {
    const { servers, output } = startPreview(t, '0');
    await until(() => output.log.length > 0, 'the server listens');
    const port = portOf(servers[0]);
    assert.ok(output.log[0].endsWith(`server is running at http://localhost:${port}`));

    const about = await fetch(`http://localhost:${port}/about/`);
    assert.equal(await about.text(), '<h1>about</h1>');
    const missing = await fetch(`http://localhost:${port}/nope/`);
    assert.equal(missing.status, 404);
  });

  test('exits 1 and suggests the next port when the port is taken', async (t) => {
    const occupant = http.createServer();
    await new Promise<void>((resolve) => { occupant.listen(0, resolve); });
    t.after(() => { occupant.close(); });
    const port = portOf(occupant);

    const { output, exitCodes } = startPreview(t, String(port));
    await until(() => exitCodes.length > 0, 'the script exits');
    assert.equal(exitCodes[0], 1);
    assert.match(output.error[0], new RegExp(`Port ${port} is already in use`));
    assert.match(output.error[1], new RegExp(`PORT=${port + 1} npm run preview:production`));
    assert.deepEqual(output.log, []);
  });

  test('exits 1 with the reason for any other server error', async (t) => {
    const { servers, output, exitCodes } = startPreview(t, '0');
    await until(() => output.log.length > 0, 'the server listens');
    servers[0].emit('error', Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    assert.deepEqual(exitCodes, [1]);
    assert.equal(output.error.length, 1, 'no port hint');
    assert.match(output.error[0], /Server error: permission denied/);
  });
});

describe('static file server', () => {
  test('serves the directory passed on the command line', async (t) => {
    const dir = makeTempDir(t, { 'index.html': '<h1>golden</h1>' });
    const servers = trackServers(t);
    const output = captureConsole(t);
    loadScript(t, 'bin/serve.ts', { argv: [dir, '0'] });
    await until(() => output.log.length > 0, 'the server listens');
    assert.ok(output.log[0].startsWith(`Serving ${dir} on http://localhost:`));

    const response = await fetch(`http://localhost:${portOf(servers[0])}/`);
    assert.equal(await response.text(), '<h1>golden</h1>');
  });

  test('exits 1 with the reason, and never claims to serve, when the port is taken', async (t) => {
    const occupant = http.createServer();
    await new Promise<void>((resolve) => { occupant.listen(0, resolve); });
    t.after(() => { occupant.close(); });
    const port = portOf(occupant);

    const output = captureConsole(t);
    const exitCodes = captureExit(t);
    loadScript(t, 'bin/serve.ts', { argv: [makeTempDir(t), String(port)] });
    await until(() => exitCodes.length > 0 || output.log.length > 0, 'the script reports a result');
    assert.deepEqual(output.log, []);
    assert.deepEqual(exitCodes, [1]);
    assert.match(output.error[0], new RegExp(`EADDRINUSE.*${port}`));
  });

  test('exits 1 with usage help when an argument is missing', (t) => {
    const servers = trackServers(t);
    const output = captureConsole(t);
    const exitCodes = captureExit(t, { stopOnFirst: true });
    assert.throws(() => loadScript(t, 'bin/serve.ts', { argv: ['golden'] }), /process\.exit\(1\)/);
    assert.deepEqual(exitCodes, [1]);
    assert.deepEqual(output.error, ['Usage: node bin/serve.ts <directory> <port>']);
    assert.equal(servers.length, 0);
  });
});
