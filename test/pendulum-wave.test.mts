import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { DOMWindow } from 'jsdom';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage, CanvasCall } from './helpers/browser-page.mts';

type AudioFeature = 'AudioContext' | 'webkitAudioContext';

/** One audio node, with everything the page did to it. */
interface AudioNodeRecord {
  kind: string;
  /** Scheduled parameter changes, as [parameter, method, ...arguments]. */
  automation: unknown[][];
  connections: unknown[];
  started: number[];
  stopped: number[];
  disconnected: boolean;
  [property: string]: unknown;
}

interface AudioStub {
  state: string;
  resumes: number;
  destination: { kind: string };
  nodes: AudioNodeRecord[];
  buffers: Float32Array[][];
}

const PIVOT = { x: 500, y: 50 };
const LONGEST = 890;
const FRAME_MS = 16;
const PARAMETERS = ['gain', 'frequency', 'pan', 'threshold', 'knee', 'ratio', 'attack', 'release'];

/** Creates an audio node that records connections, schedules and parameter changes. */
function createNode(kind: string): AudioNodeRecord {
  const node: AudioNodeRecord = {
    kind,
    automation: [],
    connections: [],
    started: [],
    stopped: [],
    disconnected: false,
    connect: (target: unknown) => node.connections.push(target),
    disconnect: () => {
      node.disconnected = true;
    },
    start: (time: number) => node.started.push(time),
    stop: (time: number) => node.stopped.push(time),
  };
  PARAMETERS.forEach((parameter) => {
    const methods = ['setValueAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime'];
    node[parameter] = Object.fromEntries(methods.map((method) => [
      method,
      (...args: number[]) => node.automation.push([parameter, method, ...args])
    ]));
  });
  return node;
}

/** Installs a recording audio context under the given name. */
function installAudio(window: DOMWindow, name: AudioFeature, options: { panner: boolean }): AudioStub {
  const audio: AudioStub = {
    state: 'suspended',
    resumes: 0,
    destination: { kind: 'destination' },
    nodes: [],
    buffers: [],
  };

  /** Returns a factory for one kind of node. */
  const factory = (kind: string) => (): AudioNodeRecord => {
    const node = createNode(kind);
    audio.nodes.push(node);
    return node;
  };
  const context = {
    sampleRate: 10,
    currentTime: 2,
    destination: audio.destination,
    get state(): string {
      return audio.state;
    },
    resume: () => {
      audio.resumes += 1;
      audio.state = 'running';
      return Promise.resolve();
    },
    createBuffer: (channels: number, length: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      audio.buffers.push(data);
      return { getChannelData: (channel: number) => data[channel] };
    },
    createBufferSource: factory('source'),
    createConvolver: factory('convolver'),
    createDynamicsCompressor: factory('compressor'),
    createGain: factory('gain'),
    createOscillator: factory('oscillator'),
    createStereoPanner: options.panner ? factory('panner') : undefined,
  };
  Object.assign(window, {
    [name]: function AudioContextStub() {
      return context;
    },
  });
  return audio;
}

/** Loads the page with recording audio available. */
async function loadPendulums(
  t: TestContext,
  { name = 'AudioContext', panner = true }: { name?: AudioFeature; panner?: boolean } = {},
): Promise<{ page: BrowserPage; audio: AudioStub }> {
  const audio: AudioStub[] = [];
  const page = await loadPage(t, {
    goldenPath: '/posts/pendulum-wave/',
    script: 'posts/pendulum-wave.ts',
    setup: (window) => {
      audio.push(installAudio(window, name, { panner }));
    },
  });
  return { page, audio: audio[0] };
}

/** Returns the bobs of the latest image, longest pendulum first. */
function latestBobs(page: BrowserPage): CanvasCall[] {
  const { calls } = page.context();
  const start = calls.map(({ method }) => method).lastIndexOf('rect');
  return calls.slice(start).filter(({ method }) => method === 'arc');
}

/** Asserts a bob's position from its string's length and angle. */
function assertBob(bob: CanvasCall, length: number, angle: number): void {
  const [x, y] = bob.args.map(Number);
  assert.ok(Math.abs(x - (PIVOT.x + length * Math.sin(angle))) < 1e-6, `x was ${x}`);
  assert.ok(Math.abs(y - (PIVOT.y + length * Math.cos(angle))) < 1e-6, `y was ${y}`);
}

/** Returns a parameter's value on a node. */
function valueOf(node: AudioNodeRecord, parameter: string): unknown {
  return (node[parameter] as { value?: unknown }).value;
}

/** Returns every node of one kind. */
function nodesOf(audio: AudioStub, kind: string): AudioNodeRecord[] {
  return audio.nodes.filter((node) => node.kind === kind);
}

describe('pendulum wave', () => {
  test('starts with every pendulum pulled to 45 degrees and waits', async (t) => {
    const { page } = await loadPendulums(t);
    const bobs = latestBobs(page);
    assert.equal(bobs.length, 15);
    assertBob(bobs[0], LONGEST, Math.PI / 4);
    assertBob(bobs[14], LONGEST * 0.3, Math.PI / 4);
    assert.equal(page.pendingFrames(), 0);

    const colors = page.context().callsTo('fill').slice(1).map(({ fillStyle }) => fillStyle);
    assert.equal(colors[0], 'hsl(0, 80%, 55%)');
    assert.equal(new Set(colors).size, 15);
  });

  test('swings each pendulum at its own period, scaled by the speed', async (t) => {
    const { page } = await loadPendulums(t);
    page.setValue('#speed', '0.5');
    assert.equal(page.query('#speed-value').textContent, '0.5x');
    page.query('#start-button').click();
    assert.equal(page.query('#start-button').style.display, 'none');

    // The first frame only starts the clock.
    page.runFrames(2, 1000);
    const bobs = latestBobs(page);
    assertBob(bobs[0], LONGEST, (Math.PI / 4) * Math.cos((2 * Math.PI * 0.5) / 3));
    assertBob(bobs[14], LONGEST * 0.3, (Math.PI / 4) * Math.cos((2 * Math.PI * 0.5) / (60 / 34)));
  });

  test('builds one decaying reverb and unlocks suspended audio', async (t) => {
    const { page, audio } = await loadPendulums(t);
    page.query('#start-button').click();
    const [impulse, unlock] = audio.buffers;
    assert.equal(impulse.length, 2);
    assert.equal(impulse[0].length, 80, 'eight seconds');
    const loudest = (samples: Float32Array): number => Math.max(...samples.map(Math.abs));
    assert.ok(loudest(impulse[0].slice(-20)) <= 0.0625, 'the last quarter has nearly died away');
    assert.ok(loudest(impulse[0].slice(0, 20)) > 0.5);

    const [compressor] = nodesOf(audio, 'compressor');
    assert.deepEqual(compressor.connections, [audio.destination]);
    assert.equal(unlock[0].length, 1);
    assert.deepEqual(nodesOf(audio, 'source')[0].started, [0]);
    assert.equal(audio.resumes, 1);
  });

  test('plays a tone and flashes a bob as it crosses the center', async (t) => {
    const { page, audio } = await loadPendulums(t);
    page.setValue('#speed', '1');
    page.query('#start-button').click();
    // The shortest pendulum's quarter period is 60 / 34 / 4 = 0.441 seconds.
    page.runFrames(28, FRAME_MS);
    assert.equal(nodesOf(audio, 'oscillator').length, 0);
    assert.equal(latestBobs(page)[14].args[2], 14);

    page.runFrames(1, FRAME_MS);
    const oscillators = nodesOf(audio, 'oscillator');
    assert.deepEqual(oscillators.map((node) => valueOf(node, 'frequency')), [1760, 3520]);
    assert.deepEqual(oscillators.map(({ started, stopped }) => [started, stopped]), [[[2], [8]], [[2], [8]]]);
    const [panner] = nodesOf(audio, 'panner');
    assert.ok(Math.abs(Number(valueOf(panner, 'pan')) - 0.7) < 1e-9, 'the shortest is on the right');
    assert.deepEqual(panner.connections, [
      nodesOf(audio, 'gain').find((node) => valueOf(node, 'gain') === 0.45),
      nodesOf(audio, 'convolver')[0]
    ]);

    const [flashing] = latestBobs(page).slice(-1);
    assert.ok(Math.abs(Number(flashing.args[2]) - 18.9) < 1e-9);
    assert.equal(page.context().callsTo('stroke').at(-1)?.strokeStyle, 'rgba(255, 255, 255, 1)');
    page.runFrames(1, FRAME_MS);
    const fading = Number(latestBobs(page)[14].args[2]);
    assert.ok(fading < 18.9 && fading > 14, `radius was ${fading}`);
  });

  test('releases a tone\'s nodes once it ends', async (t) => {
    const { page, audio } = await loadPendulums(t);
    page.setValue('#speed', '1');
    page.query('#start-button').click();
    const sharedNodes = audio.nodes.length;
    page.runFrames(29, FRAME_MS);
    const toneNodes = audio.nodes.slice(sharedNodes);
    const { onended } = toneNodes[0];
    assert.ok(typeof onended === 'function');
    onended();
    assert.equal(toneNodes.length, 6);
    assert.ok(toneNodes.every(({ disconnected }) => disconnected));
    assert.ok(audio.nodes.slice(0, sharedNodes).every(({ disconnected }) => !disconnected));
  });

  test('older Safari plays without stereo panning and resumes interrupted audio', async (t) => {
    const { page, audio } = await loadPendulums(t, { name: 'webkitAudioContext', panner: false });
    page.setValue('#speed', '1');
    page.query('#start-button').click();
    audio.state = 'interrupted';
    page.runFrames(29, FRAME_MS);
    assert.equal(audio.resumes, 2);
    const merged = nodesOf(audio, 'gain').at(-1);
    assert.deepEqual(merged?.connections.map((node) => (node as AudioNodeRecord).kind), ['gain', 'convolver']);
    const { onended } = nodesOf(audio, 'oscillator')[0];
    assert.ok(typeof onended === 'function');
    onended();
    assert.ok(merged?.disconnected);
  });

  test('stays still when the browser has no audio support', async (t) => {
    const page = await loadPage(t, {
      goldenPath: '/posts/pendulum-wave/',
      script: 'posts/pendulum-wave.ts',
    });
    page.query('#start-button').click();
    assert.equal(page.pendingFrames(), 0);
    assert.notEqual(page.query('#start-button').style.display, 'none');
  });

  test('pausing freezes time and resuming continues from there', async (t) => {
    const { page, audio } = await loadPendulums(t);
    const button = page.query('#pause-button');
    page.query('#start-button').click();
    page.runFrames(10, FRAME_MS);
    const before = latestBobs(page).map(({ args }) => args);

    button.click();
    assert.equal(button.textContent, 'Play');
    assert.equal(page.pendingFrames(), 0);
    page.tick(60_000);
    audio.state = 'suspended';
    button.click();
    assert.equal(button.textContent, 'Pause');
    assert.equal(audio.resumes, 2);
    page.runFrames(1, FRAME_MS);
    assert.deepEqual(latestBobs(page).map(({ args }) => args), before);
    page.runFrames(1, FRAME_MS);
    assert.notDeepEqual(latestBobs(page).map(({ args }) => args), before);
  });

  test('starting while paused shows one still image, and Play then runs the wave', async (t) => {
    const { page } = await loadPendulums(t);
    const button = page.query('#pause-button');
    button.click();
    page.query('#start-button').click();
    page.runFrames(1, FRAME_MS);
    assert.equal(button.textContent, 'Play');
    assert.equal(page.pendingFrames(), 0);
    const still = latestBobs(page).map(({ args }) => args);

    button.click();
    assert.equal(button.textContent, 'Pause');
    assert.equal(page.pendingFrames(), 1);
    page.runFrames(2, FRAME_MS);
    assert.notDeepEqual(latestBobs(page).map(({ args }) => args), still);
    assert.equal(page.pendingFrames(), 1, 'only one loop is running');
  });

  test('resetting while paused redraws the starting position', async (t) => {
    const { page } = await loadPendulums(t);
    const initial = latestBobs(page).map(({ args }) => args);
    page.query('#start-button').click();
    page.runFrames(10, FRAME_MS);
    page.query('#pause-button').click();
    assert.notDeepEqual(latestBobs(page).map(({ args }) => args), initial);
    page.query('#reset-button').click();
    assert.deepEqual(latestBobs(page).map(({ args }) => args), initial);
  });

  test('the count slider changes how many pendulums swing', async (t) => {
    const { page } = await loadPendulums(t);
    page.query('#start-button').click();
    page.setValue('#pendulum-count', '5');
    assert.equal(page.query('#pendulum-count-value').textContent, '5');
    page.runFrames(1);
    const bobs = latestBobs(page);
    assert.equal(bobs.length, 5);
    assertBob(bobs[4], LONGEST * 0.3, Math.PI / 4);
  });

  test('trails fade old images instead of wiping them', async (t) => {
    const { page } = await loadPendulums(t);
    page.query('#start-button').click();
    page.runFrames(1);
    page.query('#trails').click();
    page.context().calls.length = 0;
    page.runFrames(1);
    const [wash] = page.context().calls;
    assert.equal(wash.method, 'fillRect');
    assert.deepEqual(wash.args, [0, 0, 1000, 1000]);
    assert.equal(wash.fillStyle, 'rgba(255, 255, 255, 0.08)');
    assert.equal(page.context().callsTo('clearRect').length, 0);
  });

  test('resizing while paused redraws, because it wipes the canvas', async (t) => {
    const { page } = await loadPendulums(t);
    const { calls } = page.context();
    calls.length = 0;
    page.fire(page.window, 'resize');
    assert.equal(calls.length, 0, 'the next frame will redraw a running wave');
    page.query('#pause-button').click();
    page.fire(page.window, 'resize');
    assert.equal(latestBobs(page).length, 15);
  });

  test('does nothing on a page missing its controls', async (t) => {
    const page = await loadPage(t, {
      body: '<canvas id="canvas"></canvas><button id="start-button"></button>',
      script: 'posts/pendulum-wave.ts',
    });
    page.query('#start-button').click();
    assert.equal(page.context().calls.length, 0);
    assert.equal(page.pendingFrames(), 0);
  });
});
