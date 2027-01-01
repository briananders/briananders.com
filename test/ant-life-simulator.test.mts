import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { TestContext } from 'node:test';
import { loadPage, loadStylesheet } from './helpers/browser-page.mts';
import type { BrowserPage, CanvasCall, LoadPageOptions } from './helpers/browser-page.mts';

const require = createRequire(import.meta.url);

interface Ant { x: number; y: number; heading: number }

interface Simulation {
  size: number;
  rule: string;
  steps: number;
  ants: Ant[];
  colorAt: (x: number, y: number) => number;
  addAnt: (x: number, y: number) => void;
  step: () => void;
}

const { Simulation, keepTurns, parseRule } = require('../src/ts/posts/ant-life-simulator/_simulation.ts') as {
  Simulation: new (size: number, rule: string) => Simulation;
  keepTurns: (text: string) => string;
  parseRule: (text: string) => string | null;
};

const [UP, RIGHT, DOWN, LEFT] = [0, 1, 2, 3];

/** Builds a board with one ant. */
function boardWithAnt(rule: string, size: number, x: number, y: number): Simulation {
  const simulation = new Simulation(size, rule);
  simulation.addAnt(x, y);
  return simulation;
}

/** Takes several steps. */
function advance(simulation: Simulation, count: number): void {
  for (let step = 0; step < count; step += 1) simulation.step();
}

/** Lists the colors around the first ant, row by row. */
function surroundings({ ants: [ant], colorAt }: Simulation, radius: number): number[] {
  const colors: number[] = [];
  for (let y = -radius; y <= radius; y += 1) {
    for (let x = -radius; x <= radius; x += 1) colors.push(colorAt(ant.x + x, ant.y + y));
  }
  return colors;
}

describe("Langton's ant simulation", () => {
  test('starts blank, with each new ant facing up', () => {
    const simulation = boardWithAnt('RL', 5, 2, 3);
    assert.equal(simulation.steps, 0);
    assert.deepEqual(simulation.ants, [{ x: 2, y: 3, heading: UP }]);
    assert.deepEqual(surroundings(simulation, 2), new Array(25).fill(0));
  });

  test('turns right on dark squares and left on white ones, flipping each square it leaves', () => {
    const simulation = boardWithAnt('RL', 9, 4, 4);
    // Four right turns close a square, then the first white square turns the ant left.
    const path = [
      { x: 5, y: 4, heading: RIGHT },
      { x: 5, y: 5, heading: DOWN },
      { x: 4, y: 5, heading: LEFT },
      { x: 4, y: 4, heading: UP },
      { x: 3, y: 4, heading: LEFT }
    ];
    path.forEach((expected, index) => {
      simulation.step();
      assert.deepEqual(simulation.ants[0], expected, `step ${index + 1}`);
    });
    assert.equal(simulation.steps, 5);
    assert.equal(simulation.colorAt(4, 4), 0, 'the revisited square is dark again');
    [[5, 4], [5, 5], [4, 5]].forEach(([x, y]) => assert.equal(simulation.colorAt(x, y), 1));
  });

  const edges = [
    { name: 'right', rule: 'RL', from: [4, 2], to: { x: 0, y: 2, heading: RIGHT } },
    { name: 'left', rule: 'LR', from: [0, 2], to: { x: 4, y: 2, heading: LEFT } }
  ];
  edges.forEach(({ name, rule, from: [x, y], to }) => {
    test(`wraps around the ${name} edge`, () => {
      const simulation = boardWithAnt(rule, 5, x, y);
      simulation.step();
      assert.deepEqual(simulation.ants[0], to);
    });
  });

  test('wraps around the bottom edge, then back over the top one', () => {
    const simulation = boardWithAnt('RL', 5, 1, 4);
    advance(simulation, 2);
    assert.deepEqual(simulation.ants[0], { x: 2, y: 0, heading: DOWN });
    advance(simulation, 2);
    assert.deepEqual(simulation.ants[0], { x: 1, y: 4, heading: UP });
    assert.equal(simulation.colorAt(6, -1), 1, 'colors wrap too');
  });

  test('cycles through one color per turn in the rule', () => {
    // Turning right every time retraces the same four squares.
    const simulation = boardWithAnt('RRR', 9, 4, 4);
    [1, 2, 0].forEach((color, lap) => {
      advance(simulation, 4);
      assert.equal(simulation.colorAt(4, 4), color, `lap ${lap + 1}`);
      assert.deepEqual(simulation.ants[0], { x: 4, y: 4, heading: UP });
    });
  });

  test('moves every ant once per step, each seeing the changes before it', () => {
    const simulation = boardWithAnt('RL', 9, 4, 4);
    simulation.addAnt(4, 4);
    simulation.step();
    assert.equal(simulation.steps, 1);
    assert.deepEqual(simulation.ants, [
      { x: 5, y: 4, heading: RIGHT },
      { x: 3, y: 4, heading: LEFT }
    ]);
    assert.equal(simulation.colorAt(4, 4), 0, 'flipped twice');
  });

  test('settles into the highway: the same moves, two squares further along a diagonal, every 104 steps', () => {
    const PERIOD = 104;
    const simulation = boardWithAnt('RL', 256, 128, 128);

    /** Runs one period and reports how far the ant got. */
    const travel = (): number[] => {
      const { x, y } = simulation.ants[0];
      advance(simulation, PERIOD);
      return [Math.abs(simulation.ants[0].x - x), Math.abs(simulation.ants[0].y - y)];
    };

    advance(simulation, 5000);
    const chaotic = Array.from({ length: 10 }, travel);
    assert.ok(chaotic.some((distance) => String(distance) !== '2,2'), 'still chaotic after 5,000 steps');

    advance(simulation, 11000 - simulation.steps);
    const { heading } = simulation.ants[0];
    const view = surroundings(simulation, 3);
    for (let period = 0; period < 10; period += 1) {
      assert.deepEqual(travel(), [2, 2]);
      assert.equal(simulation.ants[0].heading, heading);
      assert.deepEqual(surroundings(simulation, 3), view);
    }
  });
});

describe('parseRule', () => {
  test('accepts 2 to 12 turns in either case, ignoring spaces around them', () => {
    assert.equal(parseRule('RL'), 'RL');
    assert.equal(parseRule('  llrr '), 'LLRR');
    assert.equal(parseRule('LLRRRLRLRLLR'), 'LLRRRLRLRLLR');
  });

  test('rejects anything else', () => {
    ['', 'R', 'RLX', 'R L', 'RLRLRLRLRLRLR', '12'].forEach((text) => assert.equal(parseRule(text), null, text));
  });
});

describe('keepTurns', () => {
  test('drops everything except L and R, leaving their case alone', () => {
    assert.equal(keepTurns('RL'), 'RL');
    assert.equal(keepTurns('r-l, R2x L\n'), 'rlRL');
    assert.equal(keepTurns('123'), '');
    assert.equal(keepTurns(''), '');
  });
});

const BOARD_SQUARES = 160;
const CENTER = 80;
/** Screen pixels per square in these tests. */
const SQUARE = 4;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

interface AntPage extends BrowserPage {
  /** Text shown for the step and ant counts. */
  counts: () => [steps: string | null, ants: string | null];
  /** Drawing calls since the last look. */
  drawn: (method: string) => CanvasCall[];
  /** Clicks the board at a square. */
  clickSquare: (x: number, y: number) => void;
  /** Resizes the board on screen. */
  resize: (width: number) => void;
}

/** Reads the color a swatch in the rule key shows. */
function swatchColor(swatch: HTMLElement): string {
  return swatch.style.getPropertyValue('--swatch');
}

/** An arrowhead's tip, in squares. */
type Tip = [x: number, y: number];

/** What a series of drawing calls leaves on the board. */
interface Picture {
  /** Fill color of each square, by "x,y". Squares never filled are missing. */
  squares: Map<string, unknown>;
  /** Squares still covered by an arrowhead. */
  covered: Set<string>;
  /** Every arrowhead tip drawn, oldest first. */
  tips: Tip[];
}

/** Replays drawing calls the way a real canvas layers them. */
function replay(calls: CanvasCall[]): Picture {
  const picture: Picture = { squares: new Map(), covered: new Set(), tips: [] };
  let corners: Tip[] = [];
  calls.forEach(({ method, args, fillStyle }) => {
    const [x, y, width] = (args as number[]).map((value) => value / SQUARE);
    if (method === 'fillRect' && width === BOARD_SQUARES) {
      picture.squares.clear();
      picture.covered.clear();
    } else if (method === 'fillRect') {
      picture.squares.set(`${x},${y}`, fillStyle);
      picture.covered.delete(`${x},${y}`);
    } else if (method === 'moveTo') {
      picture.tips.push([x, y]);
      corners = [[x, y]];
    } else if (method === 'lineTo') {
      corners.push([x, y]);
    } else if (method === 'fill') {
      corners.forEach(([cornerX, cornerY]) => {
        const [column, row] = [Math.floor(cornerX), Math.floor(cornerY)];
        const isOnBoard = [column, row].every((value) => value >= 0 && value < BOARD_SQUARES);
        if (isOnBoard) picture.covered.add(`${column},${row}`);
      });
    }
  });
  return picture;
}

/** Checks that an arrowhead's tip points out of an ant's square in the direction it faces. */
function assertTip([tipX, tipY]: Tip, { x, y, heading }: Ant): void {
  const [aheadX, aheadY] = [[0, -1], [1, 0], [0, 1], [-1, 0]][heading];
  const [offsetX, offsetY] = [tipX - (x + 0.5), tipY - (y + 0.5)];
  const [forward, sideways] = [offsetX * aheadX + offsetY * aheadY, offsetX * aheadY + offsetY * aheadX];
  assert.ok(forward > 0.5 && forward < 2, `tip is ${forward} squares ahead`);
  assert.ok(Math.abs(sideways) < 1e-6, `tip is ${sideways} squares to the side`);
}

/** Loads the page with a board that measures 640px across. */
async function loadAntPage(t: TestContext, options: Partial<LoadPageOptions> = {}): Promise<AntPage> {
  let boardWidth = BOARD_SQUARES * SQUARE;
  const page = await loadPage(t, {
    goldenPath: '/posts/ant-life-simulator/',
    script: 'posts/ant-life-simulator/index.ts',
    ...options,
    setup: (window) => {
      Object.defineProperty(window.HTMLCanvasElement.prototype, 'clientWidth', { get: () => boardWidth });
      options.setup?.(window);
    },
  });
  // The page starts once its styles have loaded, because they set the board's size.
  page.document.querySelectorAll('link[href*=".css"]').forEach((link) => loadStylesheet(page, link));
  const context = page.context('#board');
  return {
    ...page,
    counts: () => [page.query('#step-count').textContent, page.query('#ant-count').textContent],
    drawn: (method) => {
      const calls = context.callsTo(method);
      context.calls.length = 0;
      return calls;
    },
    clickSquare: (x, y) => {
      page.fire(page.query('#board'), 'click', { offsetX: (x + 0.5) * SQUARE, offsetY: (y + 0.5) * SQUARE });
    },
    resize: (width) => {
      boardWidth = width;
      page.fire(page.window, 'resize');
    },
  };
}

describe("Langton's ant page", () => {
  test('plays on load at the chosen speed', async (t) => {
    const page = await loadAntPage(t);
    assert.deepEqual(page.counts(), ['0', '1']);
    assert.equal(page.query('#play').textContent, 'Pause');
    assert.ok(page.query('#play').classList.contains('pause'));

    page.runFrames(1);
    // 960 steps per second for 50ms.
    page.runFrames(1, 50);
    assert.equal(page.counts()[0], '48');

    page.setValue('#speed', '0');
    assert.equal(page.query('#speed-value').textContent, '1 step/s');
    page.runFrames(9, 100);
    assert.equal(page.counts()[0], '48', 'slow speeds wait for a whole step');
    page.runFrames(2, 100);
    assert.equal(page.counts()[0], '49');

    page.setValue('#speed', '7');
    assert.equal(page.query('#speed-value').textContent, '15,360 steps/s');
    assert.equal(page.query('#speed').getAttribute('aria-valuetext'), '15,360 steps/s');
  });

  test('does not race to catch up after the tab was in the background', async (t) => {
    const page = await loadAntPage(t);
    page.runFrames(1);
    page.runFrames(1, 60_000);
    assert.equal(page.counts()[0], '96', 'at most a tenth of a second of steps');
  });

  test('waits for the visitor to press play when they prefer reduced motion', async (t) => {
    const page = await loadAntPage(t, { matchingMedia: [REDUCED_MOTION] });
    assert.equal(page.pendingFrames(), 0);
    assert.equal(page.query('#play').textContent, 'Play');
    assert.ok(page.query('#play').classList.contains('play'));

    page.query('#play').click();
    page.runFrames(1);
    page.runFrames(1, 50);
    assert.equal(page.counts()[0], '48');
  });

  test('waits when animations are disabled in the URL', async (t) => {
    const page = await loadAntPage(t, { url: 'http://localhost/posts/ant-life-simulator/?disable-animations' });
    assert.equal(page.pendingFrames(), 0);
  });

  test('pauses, and resumes without counting the time in between', async (t) => {
    const page = await loadAntPage(t);
    page.runFrames(1);
    page.query('#play').click();
    assert.equal(page.pendingFrames(), 0);
    page.tick(5000);
    page.query('#play').click();
    page.runFrames(1);
    assert.equal(page.counts()[0], '0');
  });

  test('step pauses and moves once, redrawing only what changed', async (t) => {
    const page = await loadAntPage(t);
    page.drawn('fillRect');
    page.query('#step').click();
    assert.deepEqual(page.counts(), ['1', '1']);
    assert.equal(page.query('#play').textContent, 'Play');
    assert.equal(page.pendingFrames(), 0);
    const squares = page.drawn('fillRect');
    assert.ok(squares.length < 20, `${squares.length} squares drawn`);
    const start = squares.filter(({ args }) => args[0] === CENTER * SQUARE && args[1] === CENTER * SQUARE).at(-1);
    assert.equal(start?.fillStyle, swatchColor(page.query('#rule-key li:nth-child(2) .swatch')));
  });

  test('the picture matches the simulation after many steps, with ants on the edges', async (t) => {
    const page = await loadAntPage(t, { matchingMedia: [REDUCED_MOTION] });
    const { calls } = page.context('#board');
    const expected = boardWithAnt('LLRR', BOARD_SQUARES, CENTER, CENTER);
    page.setValue('#preset', 'LLRR');
    [[0, 0], [159, 80], [81, 80]].forEach(([x, y]) => {
      page.clickSquare(x, y);
      expected.addAnt(x, y);
    });
    for (let step = 0; step < 300; step += 1) page.query('#step').click();
    // Several steps in one frame, too.
    page.query('#play').click();
    page.runFrames(1);
    page.runFrames(1, 50);
    advance(expected, 348);

    const colors = [...page.document.querySelectorAll<HTMLElement>('#rule-key .swatch')].map(swatchColor);
    const { squares, covered, tips } = replay(calls);
    const wrong: string[] = [];
    for (let y = 0; y < BOARD_SQUARES; y += 1) {
      for (let x = 0; x < BOARD_SQUARES; x += 1) {
        const shown = squares.get(`${x},${y}`) ?? colors[0];
        if (shown !== colors[expected.colorAt(x, y)]) wrong.push(`${x},${y}`);
      }
    }
    assert.deepEqual(wrong, []);

    const leftovers = [...covered].filter((square) => {
      const [x, y] = square.split(',').map(Number);
      return !expected.ants.some((ant) => Math.abs(ant.x - x) <= 1 && Math.abs(ant.y - y) <= 1);
    });
    assert.deepEqual(leftovers, [], 'no arrowheads left behind');
    tips.slice(-4).forEach((tip, index) => assertTip(tip, expected.ants[index]));
  });

  test('reset clears the trail and extra ants, and stays paused if it was', async (t) => {
    const page = await loadAntPage(t);
    page.clickSquare(3, 7);
    page.query('#step').click();
    assert.deepEqual(page.counts(), ['1', '2']);
    page.drawn('fillRect');
    page.query('#reset').click();
    assert.deepEqual(page.counts(), ['0', '1']);
    assert.equal(page.pendingFrames(), 0);
    const [background, ...rest] = page.drawn('fillRect');
    assert.deepEqual(background.args, [0, 0, 640, 640]);
    assert.deepEqual(rest, []);
  });

  test('clicking the board drops an ant on that square', async (t) => {
    const page = await loadAntPage(t, { matchingMedia: [REDUCED_MOTION] });
    page.drawn('moveTo');
    page.clickSquare(3, 7);
    assert.equal(page.counts()[1], '2');
    assertTip(replay(page.drawn('moveTo')).tips[0], { x: 3, y: 7, heading: UP });
  });

  test('a click on the border lands on the nearest square', async (t) => {
    const page = await loadAntPage(t, { matchingMedia: [REDUCED_MOTION] });
    page.drawn('moveTo');
    page.fire(page.query('#board'), 'click', { offsetX: -1, offsetY: 641 });
    assertTip(replay(page.drawn('moveTo')).tips[0], { x: 0, y: 159, heading: UP });
  });

  test('add ant places ants at random until the board has 16', async (t) => {
    const page = await loadAntPage(t);
    const button = page.query<HTMLButtonElement>('#add-ant');
    for (let ants = 2; ants <= 16; ants += 1) {
      assert.equal(button.disabled, false);
      button.click();
      assert.equal(page.counts()[1], String(ants));
    }
    assert.equal(button.disabled, true);
    page.clickSquare(1, 1);
    assert.equal(page.counts()[1], '16');
    page.query('#reset').click();
    assert.equal(button.disabled, false);
  });

  test('choosing a pattern restarts with its rule and shows the turn for each color', async (t) => {
    const page = await loadAntPage(t);
    page.query('#step').click();
    page.setValue('#preset', 'LLRR');
    assert.equal(page.query<HTMLInputElement>('#rule').value, 'LLRR');
    assert.deepEqual(page.counts(), ['0', '1']);
    const key = [...page.document.querySelectorAll<HTMLElement>('#rule-key li')];
    assert.deepEqual(key.map((item) => item.textContent), ['L', 'L', 'R', 'R']);
    const colors = new Set(key.map((item) => swatchColor(item.querySelector<HTMLElement>('.swatch')!)));
    assert.equal(colors.size, 4);
  });

  test('all 12 colors are defined and different', async (t) => {
    const page = await loadAntPage(t);
    page.setValue('#rule', 'LRLRLRLRLRLR');
    const swatches = [...page.document.querySelectorAll<HTMLElement>('#rule-key .swatch')];
    const colors = new Set(swatches.map(swatchColor).filter(Boolean));
    assert.equal(colors.size, 12);
  });

  test('reset keeps the chosen rule and drops an unfinished one', async (t) => {
    const page = await loadAntPage(t, { matchingMedia: [REDUCED_MOTION] });
    page.setValue('#preset', 'LLRR');
    page.setValue('#rule', 'RX');
    page.query('#reset').click();
    assert.equal(page.query<HTMLInputElement>('#rule').value, 'LLRR');
    assert.equal(page.query('#rule').getAttribute('aria-invalid'), 'false');
    assert.equal(page.query('#rule-error').textContent, '');
    page.drawn('moveTo');
    page.query('#step').click();
    assertTip(replay(page.drawn('moveTo')).tips[0], { x: CENTER - 1, y: CENTER, heading: LEFT });
  });

  test('starts with the rule a browser restored into the rule box', async (t) => {
    const page = await loadAntPage(t, {
      setup: ({ document }) => {
        document.querySelector<HTMLInputElement>('#rule')!.value = 'RLR';
      },
    });
    assert.equal(page.query<HTMLSelectElement>('#preset').value, 'RLR');
    assert.equal(page.document.querySelectorAll('#rule-key li').length, 3);
  });

  test('choosing custom keeps the current rule and focus', async (t) => {
    const page = await loadAntPage(t);
    page.query('#step').click();
    page.query('#preset').focus();
    page.setValue('#preset', '');
    assert.equal(page.document.activeElement, page.query('#preset'));
    assert.equal(page.query<HTMLInputElement>('#rule').value, 'RL');
    assert.equal(page.counts()[0], '1');
  });

  test('a typed rule applies when valid and selects the matching pattern', async (t) => {
    const page = await loadAntPage(t);
    const preset = page.query<HTMLSelectElement>('#preset');
    page.setValue('#rule', 'rrl');
    assert.equal(page.query<HTMLInputElement>('#rule').value, 'RRL');
    assert.equal(preset.value, '');
    page.setValue('#rule', 'rlr');
    assert.equal(preset.value, 'RLR');
  });

  test('a bad rule explains itself and leaves the simulation alone', async (t) => {
    const page = await loadAntPage(t);
    const rule = page.query<HTMLInputElement>('#rule');
    page.query('#step').click();
    page.setValue('#rule', 'RX');
    assert.equal(rule.getAttribute('aria-invalid'), 'true');
    assert.match(page.query('#rule-error').textContent ?? '', /2 to 12/);
    assert.equal(page.counts()[0], '1');
    assert.equal(page.document.querySelectorAll('#rule-key li').length, 2);

    page.setValue('#rule', 'RL');
    assert.equal(rule.getAttribute('aria-invalid'), 'false');
    assert.equal(page.query('#rule-error').textContent, '');
  });

  /** Types into the rule box without leaving it, with the cursor at a position. */
  function typeRule(page: AntPage, text: string, cursor = text.length): HTMLInputElement {
    const rule = page.query<HTMLInputElement>('#rule');
    rule.value = text;
    rule.setSelectionRange(cursor, cursor);
    page.fire(rule, 'input');
    return rule;
  }

  test('typing anything but L or R removes it, says so and keeps the cursor in place', async (t) => {
    const page = await loadAntPage(t);
    const rule = typeRule(page, 'R1xLL', 3);
    assert.equal(rule.value, 'RLL');
    assert.equal(rule.selectionStart, 1);
    assert.match(page.query('#rule-error').textContent ?? '', /only .*L and R/i);
    assert.equal(rule.getAttribute('aria-invalid'), 'false');

    typeRule(page, 'RLLR');
    assert.equal(page.query('#rule-error').textContent, '');
  });

  test('typing does not restart the simulation until the rule is finished', async (t) => {
    const page = await loadAntPage(t);
    page.query('#step').click();
    const rule = typeRule(page, 'llrr');
    assert.equal(page.counts()[0], '1');
    page.fire(rule, 'change');
    assert.equal(rule.value, 'LLRR');
    assert.equal(page.counts()[0], '0');
  });

  test('a rule that is too long is flagged while typing, and never applied', async (t) => {
    const page = await loadAntPage(t);
    page.query('#step').click();
    const rule = typeRule(page, 'RLRLRLRLRLRLR');
    assert.equal(rule.getAttribute('aria-invalid'), 'true');
    assert.match(page.query('#rule-error').textContent ?? '', /2 to 12/);
    page.fire(rule, 'change');
    assert.equal(rule.getAttribute('aria-invalid'), 'true');
    assert.equal(page.counts()[0], '1');

    typeRule(page, 'RLRLRLRLRLRL');
    assert.equal(rule.getAttribute('aria-invalid'), 'false');
  });

  test('a rule that is too short is flagged only once the visitor is done typing', async (t) => {
    const page = await loadAntPage(t);
    page.query('#step').click();
    ['', 'R'].forEach((text) => {
      const rule = typeRule(page, text);
      assert.equal(rule.getAttribute('aria-invalid'), 'false');
      page.fire(rule, 'change');
      assert.equal(rule.getAttribute('aria-invalid'), 'true');
      assert.match(page.query('#rule-error').textContent ?? '', /2 to 12/);
    });
    assert.equal(page.counts()[0], '1');
  });

  test('the rule box accepts long pastes, so they are flagged instead of silently cut', async (t) => {
    const page = await loadAntPage(t);
    assert.equal(page.query('#rule').hasAttribute('maxlength'), false);
  });

  test('every example rule in the write-up is valid and listed once', async (t) => {
    const page = await loadAntPage(t);
    const items = [...page.document.querySelectorAll('#rule-examples strong')];
    const examples = items.map(({ textContent }) => textContent ?? '');
    assert.ok(examples.length >= 6);
    assert.equal(new Set(examples).size, examples.length);
    examples.forEach((rule) => assert.equal(parseRule(rule), rule));
  });

  test('the rule box is outside any form, where the site would block Enter from applying it', async (t) => {
    const page = await loadAntPage(t);
    assert.equal(page.query('#rule').closest('form'), null);
  });

  test('resizing keeps the trail and sharpens it for the new size', async (t) => {
    const page = await loadAntPage(t, { matchingMedia: [REDUCED_MOTION] });
    const board = page.query<HTMLCanvasElement>('#board');
    assert.equal(board.width, 640);
    page.query('#step').click();
    page.drawn('fillRect');

    page.resize(330);
    assert.equal(board.width, 480, 'three whole pixels per square, so squares stay even');
    assert.equal(page.counts()[0], '1');
    assert.equal(page.context('#board').callsTo('moveTo').length, 1, 'the ant is drawn again');
    const trail = page.drawn('fillRect').filter(({ args }) => args[0] === CENTER * 3 && args[1] === CENTER * 3);
    assert.equal(trail.length, 1);

    page.resize(330);
    assert.equal(page.drawn('fillRect').length, 0, 'nothing to redraw at the same size');
  });

  test('draws at the resolution of high-density screens', async (t) => {
    const page = await loadAntPage(t, {
      setup: (window) => {
        Object.defineProperty(window, 'devicePixelRatio', { value: 2 });
      },
    });
    assert.equal(page.query<HTMLCanvasElement>('#board').width, 1280);
  });
});
