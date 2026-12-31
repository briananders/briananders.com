import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

type Position = [x: number, y: number];

interface Scores {
  antsCount: number;
  antEatersCount: number;
  antsEaten: number;
  antEatersEaten: number;
  antEatersKilled: number;
}

/** The public side of the simulation board. */
interface SimulationBoard {
  width: number;
  height: number;
  getScores: () => Scores;
  move: () => void;
  render: () => void;
  destroy: () => void;
}

interface World extends BrowserPage {
  board: SimulationBoard;
  /** Random values to hand out first, then the value to repeat. */
  random: { queue: number[]; fallback: number };
  /** What the page shows at a position. */
  at: (position: Position) => string | undefined;
}

const SIZE = 20;
const PHASE_MS = 20;
// Random values that pick each direction. "Up" raises y, as in the source.
const LEFT = 0;
const RIGHT = 0.25;
const UP = 0.5;
const DOWN = 0.75;
/** Too high for either species to breed. */
const NO_BREEDING = 0.9;

const folder = 'posts/ant-life-simulator';

/** Lists positions down a column, from one y to another. */
function column(x: number, fromY: number, toY: number): Position[] {
  return Array.from({ length: toY - fromY + 1 }, (_, index) => [x, fromY + index]);
}

// 50 ants packed against the right edge and 20 anteaters against the left one.
// Ants told to go right and anteaters told to go left all stay where they are.
const PACKED_ANTS = [...column(17, 0, 9), ...column(18, 0, 19), ...column(19, 0, 19)];
const PACKED_ANT_EATERS = column(0, 0, 19);

/** Builds a board with every creature in a chosen place. */
async function createWorld(t: TestContext, ants: Position[], antEaters: Position[]): Promise<World> {
  // Too few distinct places would leave the board searching for a free one forever.
  assert.equal(new Set(ants.map(String)).size, 50);
  assert.equal(new Set([...ants, ...antEaters].map(String)).size, 70);
  const random = {
    queue: [...ants, ...antEaters].flat().map((coordinate) => (coordinate + 0.5) / SIZE),
    fallback: NO_BREEDING,
  };
  const page = await loadPage(t, {
    script: `${folder}/_board.ts`,
    body: '<div id="board"></div>',
    random: () => random.queue.shift() ?? random.fallback,
  });
  const Board = page.exports as new (element: HTMLElement, size: number) => SimulationBoard;
  const board = new Board(page.query('#board'), SIZE);
  board.render();
  return {
    ...page,
    board,
    random,
    at: ([x, y]) => page.query(`[data-x="${x}"][data-y="${y}"]`).dataset.value,
  };
}

/** Runs one whole turn with every ant and every anteater heading one way, and no breeding. */
function runTurn({ board, random, tick }: World, antDirection: number, antEaterDirection: number): void {
  board.move();
  random.fallback = antDirection;
  tick(1);
  random.fallback = antEaterDirection;
  tick(PHASE_MS);
  random.fallback = NO_BREEDING;
  tick(4 * PHASE_MS);
}

describe('ant life board', () => {
  test('starts with 50 ants and 20 anteaters where they were placed', async (t) => {
    const { at, board, document, query } = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    assert.equal(query('#board').children.length, SIZE * SIZE);
    assert.equal(query('#board').style.getPropertyValue('--size'), '20');
    assert.deepEqual(board.getScores(), {
      antsCount: 50, antEatersCount: 20, antsEaten: 0, antEatersEaten: 0, antEatersKilled: 0,
    });
    assert.equal(document.querySelectorAll('[data-value=ant]').length, 50);
    assert.equal(document.querySelectorAll('[data-value=anteater]').length, 20);
    assert.equal(at([17, 0]), 'ant');
    assert.equal(at([0, 0]), 'anteater');
    assert.equal(at([5, 5]), '');
  });

  test('picks another square when one is taken', async (t) => {
    const { at, board } = await createWorld(
      t,
      [PACKED_ANTS[0], ...PACKED_ANTS],
      [PACKED_ANTS[0], ...PACKED_ANT_EATERS],
    );
    assert.equal(board.getScores().antsCount, 50);
    assert.equal(board.getScores().antEatersCount, 20);
    assert.equal(at([17, 0]), 'ant');
  });

  const directions: Array<{ name: string; value: number; ant: Position; antEater: Position }> = [
    { name: 'left', value: LEFT, ant: [4, 5], antEater: [4, 12] },
    { name: 'right', value: RIGHT, ant: [6, 5], antEater: [6, 12] },
    { name: 'up', value: UP, ant: [5, 6], antEater: [5, 13] },
    { name: 'down', value: DOWN, ant: [5, 4], antEater: [5, 11] }
  ];
  directions.forEach(({ name, value, ant, antEater }) => {
    test(`ants, then anteaters, step ${name} by one square`, async (t) => {
      const world = await createWorld(
        t,
        [[5, 5], ...PACKED_ANTS.slice(0, 49)],
        [[5, 12], ...PACKED_ANT_EATERS.slice(0, 19)],
      );
      const { at, board, random, tick } = world;
      board.move();
      // The board is scanned by x, so the lone ant is first and the lone anteater last.
      random.queue = [value];
      random.fallback = RIGHT;
      tick(1);
      assert.equal(at(ant), 'ant');
      assert.equal(at([5, 5]), '');
      assert.equal(at([5, 12]), 'anteater', 'anteaters wait for the ants');

      random.queue = [...new Array<number>(19).fill(LEFT), value];
      tick(PHASE_MS);
      assert.equal(at(antEater), 'anteater');
      assert.equal(at([5, 12]), '');
      assert.equal(board.getScores().antsCount, 50);
      assert.equal(board.getScores().antEatersCount, 20);
    });
  });

  test('creatures stay put at the edges and when the way is blocked', async (t) => {
    const world = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    runTurn(world, RIGHT, LEFT);
    [...PACKED_ANTS].forEach((position) => assert.equal(world.at(position), 'ant'));
    [...PACKED_ANT_EATERS].forEach((position) => assert.equal(world.at(position), 'anteater'));
  });

  test('an anteater eats every ant beside it, diagonals included', async (t) => {
    const ants: Position[] = [[1, 5], [1, 7], ...PACKED_ANTS.slice(0, 48)];
    // Only (0, 6) touches those two ants, once the column around it is empty.
    const antEaters: Position[] = [[0, 6], ...column(0, 9, 19), ...column(1, 12, 19)];
    const world = await createWorld(t, ants, antEaters);
    runTurn(world, RIGHT, LEFT);
    assert.equal(world.board.getScores().antsEaten, 0, 'ants that moved out of reach are safe');

    runTurn(world, LEFT, LEFT);
    assert.equal(world.board.getScores().antsEaten, 2);
    assert.equal(world.board.getScores().antsCount, 48);
    assert.equal(world.at([1, 5]), '');
    assert.equal(world.at([1, 7]), '');
  });

  test('an anteater surrounded by ants is eaten before it can eat', async (t) => {
    // Everything packs left except 19 anteaters on the far edge.
    const ants: Position[] = [
      [0, 1], [1, 0], [1, 1], ...column(0, 3, 19), ...column(1, 3, 19), ...column(2, 3, 15)
    ];
    const world = await createWorld(t, ants, [[0, 0], ...column(19, 0, 18)]);
    runTurn(world, LEFT, RIGHT);
    assert.deepEqual(world.board.getScores(), {
      antsCount: 50, antEatersCount: 19, antsEaten: 0, antEatersEaten: 1, antEatersKilled: 0,
    });
    assert.equal(world.at([0, 0]), '');
  });

  test('anteaters starve after 12 turns without food, which ends the simulation', async (t) => {
    const world = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    let ends = 0;
    world.query('#board').addEventListener('end', () => {
      ends += 1;
    });
    for (let turn = 0; turn < 12; turn += 1) runTurn(world, RIGHT, LEFT);
    assert.equal(world.board.getScores().antEatersCount, 20);

    runTurn(world, RIGHT, LEFT);
    assert.equal(world.board.getScores().antEatersCount, 0);
    assert.equal(world.board.getScores().antEatersKilled, 20);
    assert.equal(ends, 0);
    world.board.move();
    assert.equal(ends, 1);
  });

  test('anteaters that keep moving starve just as fast', async (t) => {
    const world = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    // Pace between two columns, well away from the ants.
    const pacing = [RIGHT, LEFT];
    for (let turn = 0; turn < 12; turn += 1) runTurn(world, RIGHT, pacing[turn % 2]);
    assert.equal(world.board.getScores().antEatersCount, 20);

    runTurn(world, RIGHT, RIGHT);
    assert.equal(world.board.getScores().antEatersCount, 0);
    assert.equal(world.board.getScores().antEatersKilled, 20);
  });

  /** Runs a turn up to, but not including, the breeding phases. */
  function runToBreeding({ board, random, tick }: World): void {
    board.move();
    random.fallback = RIGHT;
    tick(1);
    random.fallback = LEFT;
    tick(PHASE_MS);
    random.fallback = NO_BREEDING;
    tick(2 * PHASE_MS);
  }

  test('neighboring anteaters breed into an empty square one time in eight', async (t) => {
    const world = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    runToBreeding(world);
    world.random.fallback = 1 / 8;
    world.tick(PHASE_MS);
    assert.equal(world.board.getScores().antEatersCount, 20);

    world.random.fallback = NO_BREEDING;
    world.tick(PHASE_MS);
    runToBreeding(world);
    // Only the first anteater breeds, into its first empty neighbor.
    world.random.queue = [0.12, 0, 0];
    world.tick(PHASE_MS);
    assert.equal(world.board.getScores().antEatersCount, 21);
    assert.equal(world.at([1, 0]), 'anteater');
  });

  test('an anteater born where another starved starts out fed', async (t) => {
    // On the first turn (0, 5) and (0, 6) eat one ant each, so they outlive the rest by a turn.
    const world = await createWorld(t, [[1, 6], [1, 7], ...PACKED_ANTS.slice(0, 48)], PACKED_ANT_EATERS);
    runTurn(world, LEFT, LEFT);
    assert.equal(world.board.getScores().antsEaten, 2);
    for (let turn = 1; turn < 12; turn += 1) runTurn(world, RIGHT, LEFT);

    runToBreeding(world);
    assert.equal(world.board.getScores().antEatersCount, 2);
    assert.equal(world.at([0, 4]), '');
    world.random.queue = [0.12, 0, 0];
    world.tick(2 * PHASE_MS);
    assert.equal(world.at([0, 4]), 'anteater');

    runTurn(world, RIGHT, LEFT);
    assert.equal(world.board.getScores().antEatersCount, 1, 'the parents starve');
    assert.equal(world.at([0, 4]), 'anteater', 'the newborn lives on');
  });

  test('neighboring ants breed into an empty square half the time', async (t) => {
    const world = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    runToBreeding(world);
    world.tick(PHASE_MS);
    world.random.fallback = 1 / 2;
    world.tick(PHASE_MS);
    assert.equal(world.board.getScores().antsCount, 50);

    runToBreeding(world);
    world.tick(PHASE_MS);
    world.random.queue = [0.49, 0, 0];
    world.tick(PHASE_MS);
    assert.equal(world.board.getScores().antsCount, 51);
    assert.equal(world.at([16, 0]), 'ant');
  });

  test('destroying the board removes its squares and creatures', async (t) => {
    const { board, query } = await createWorld(t, PACKED_ANTS, PACKED_ANT_EATERS);
    board.destroy();
    assert.equal(query('#board').children.length, 0);
    assert.equal(board.getScores().antsCount, 0);
  });
});

/** Builds a stand-in board with fixed scores. */
function boardWithScores(scores: Partial<Scores>): Pick<SimulationBoard, 'width' | 'height' | 'getScores'> {
  return {
    width: 10,
    height: 20,
    getScores: () => ({
      antsCount: 0, antEatersCount: 0, antsEaten: 0, antEatersEaten: 0, antEatersKilled: 0, ...scores,
    }),
  };
}

interface Display {
  update: () => void;
  setBoard: (board: ReturnType<typeof boardWithScores>) => void;
}

describe('ant life scores', () => {
  test('the score board rounds large counts to three digits and follows a new board', async (t) => {
    const page = await loadPage(t, {
      script: `${folder}/_score-board.ts`,
      body: '<b id="ants"></b><b id="eaters"></b><b id="eaten"></b><b id="eaters-eaten"></b><b id="killed"></b>',
    });
    const ScoreBoard = page.exports as new (options: Record<string, unknown>) => Display;
    const scoreBoard = new ScoreBoard({
      board: boardWithScores({
        antsCount: 12345, antEatersCount: 999, antsEaten: 1, antEatersEaten: 2, antEatersKilled: 3,
      }),
      antsCountElement: page.query('#ants'),
      antEatersCountElement: page.query('#eaters'),
      antsEatenElement: page.query('#eaten'),
      antEatersEatenElement: page.query('#eaters-eaten'),
      antEatersKilledElement: page.query('#killed'),
    });
    scoreBoard.update();
    const shown = ['#ants', '#eaters', '#eaten', '#eaters-eaten', '#killed'].map((id) => page.query(id).innerText);
    assert.deepEqual(shown, ['12,300', '999', '1', '2', '3']);

    scoreBoard.setBoard(boardWithScores({ antsCount: 7 }));
    assert.equal(page.query('#ants').innerText, '7');
  });

  test('the score bars show each species as a share of the whole board', async (t) => {
    const page = await loadPage(t, {
      script: `${folder}/_score-bar.ts`, body: '<i id="ants"></i><i id="eaters"></i>',
    });
    const ScoreBar = page.exports as new (options: Record<string, unknown>) => Display;
    const scoreBar = new ScoreBar({
      board: boardWithScores({ antsCount: 50, antEatersCount: 20 }),
      antsBarElement: page.query('#ants'),
      antEatersBarElement: page.query('#eaters'),
    });
    scoreBar.update();
    assert.equal(page.query('#ants').style.width, '25%');
    assert.equal(page.query('#eaters').style.width, '10%');

    scoreBar.setBoard(boardWithScores({ antsCount: 200 }));
    assert.equal(page.query('#ants').style.width, '100%');
    assert.equal(page.query('#eaters').style.width, '0%');
  });
});

describe('ant life page', () => {
  const page = { goldenPath: '/posts/ant-life-simulator/', script: `${folder}/index.ts` };

  test('start hides the overlay and runs the simulation; the end offers a replay on a fresh board', async (t) => {
    const { document, fire, query, tick } = await loadPage(t, page);
    const board = query('#board');
    const overlay = query('#overlay');
    /** Lists where the creatures are drawn. */
    const creatures = (): string[] => [...document.querySelectorAll<HTMLElement>('#board [data-value^=ant]')]
      .map(({ dataset }) => `${dataset.x},${dataset.y},${dataset.value}`);
    assert.equal(board.children.length, 100 * 100);

    query('#button').click();
    assert.ok(overlay.classList.contains('hidden'));
    const start = creatures();
    assert.equal(start.length, 70);
    tick(PHASE_MS);
    assert.equal(query('#ants-count').innerText, '50');
    assert.equal(query('#ant-eaters-count').innerText, '20');
    assert.equal(query('#ants-bar').style.width, '0.5%');
    assert.equal(query('#ant-eaters-bar').style.width, '0.2%');
    tick(100);
    assert.notDeepEqual(creatures(), start, 'the creatures have moved');

    fire(board, 'end');
    // Phases already scheduled for the current turn still finish.
    tick(100);
    assert.ok(!overlay.classList.contains('hidden'));
    assert.equal(query('#button').innerText, 'Replay');
    const stopped = creatures();
    tick(300);
    assert.deepEqual(creatures(), stopped);

    query('#button').click();
    assert.ok(overlay.classList.contains('hidden'));
    assert.equal(board.children.length, 100 * 100);
    assert.equal(creatures().length, 70);
    assert.notDeepEqual(creatures(), stopped);
    assert.equal(query('#ants-count').innerText, '50');
  });
});
