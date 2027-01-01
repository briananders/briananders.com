import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage, LoadPageOptions } from './helpers/browser-page.mts';

type Square = [row: number, column: number];

const SIZE = 8;
const page = { goldenPath: '/example/minesweeper/', script: 'example/minesweeper.ts' };

// Ten mines that leave the bottom right open:
//   * * 2 .
//   * * 3 .   and so on, with columns 0 and 1 mined down to row 4.
const MINES: Square[] = [
  [0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [2, 1], [3, 0], [3, 1], [4, 0], [4, 1]
];

/** Loads the game with mines in known squares. */
async function loadGame(t: TestContext, options: Partial<LoadPageOptions> = {}): Promise<BrowserPage> {
  let calls = 0;
  /** Yields each mine's row, then its column. */
  const random = (): number => {
    const coordinate = MINES.flat()[calls % (MINES.length * 2)];
    calls += 1;
    return (coordinate + 0.5) / SIZE;
  };
  return loadPage(t, { ...page, random, ...options });
}

/** Returns every square, row by row. */
function tiles({ document }: BrowserPage): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.mine-sweeper-tile')];
}

/** Returns one square of a beginner board. */
function tile(game: BrowserPage, [row, column]: Square): HTMLElement {
  return tiles(game)[row * SIZE + column];
}

/** Right-clicks a square. */
function flag(game: BrowserPage, square: Square): Event {
  return game.fire(tile(game, square), 'contextmenu');
}

/** Returns the squares with a class, as `row-column` labels. */
function labelsWith(game: BrowserPage, className: string): string[] {
  return tiles(game).filter((square) => square.classList.contains(className)).map((square) => square.innerHTML);
}

/** Reads a three-digit display. */
function display({ query }: BrowserPage, selector: string): string {
  return ['hundreds', 'tens', 'ones'].map((digit) => query(`${selector} .${digit}`).dataset.number).join('');
}

const MINE_LABELS = MINES.map((square) => square.join('-'));

describe('minesweeper', () => {
  test('starts with an untouched beginner board', async (t) => {
    const game = await loadGame(t);
    assert.equal(tiles(game).length, 64);
    assert.deepEqual(labelsWith(game, 'active'), []);
    assert.equal(game.query('ul.table').dataset.difficulty, 'beginner');
    assert.equal(display(game, '.time'), '000');
  });

  test('the first click places the mines and shows how many touch that square', async (t) => {
    const game = await loadGame(t);
    tile(game, [2, 2]).click();
    assert.deepEqual(labelsWith(game, 'active'), ['2-2']);
    assert.equal(tile(game, [2, 2]).dataset.value, '3');
    assert.equal(display(game, '.mine-count-down'), '010');

    tile(game, [5, 0]).click();
    assert.equal(tile(game, [5, 0]).dataset.value, '2');
  });

  test('never places a mine under the first click', async (t) => {
    // The first pick lands on the clicked square and must be skipped.
    const picks = [[7, 7], ...MINES].flat();
    const game = await loadGame(t, { random: () => ((picks.shift() ?? 0) + 0.5) / SIZE });
    tile(game, [7, 7]).click();
    assert.ok(!game.query('.face-button').classList.contains('dead'));
    assert.equal(tile(game, [7, 7]).dataset.value, '0');
  });

  test('clicking an empty area opens it out to the numbered border and wins when only mines remain', async (t) => {
    const game = await loadGame(t);
    tile(game, [7, 7]).click();
    // Every safe square joins the open area here.
    assert.equal(labelsWith(game, 'active').length, 54);
    assert.ok(game.query('.face-button').classList.contains('sunglasses'));
    assert.deepEqual(labelsWith(game, 'flag'), MINE_LABELS, 'the mines are flagged for the player');
    assert.equal(display(game, '.mine-count-down'), '000');

    assert.equal(flag(game, [0, 0]).defaultPrevented, false, 'the finished board stops responding');
    assert.deepEqual(labelsWith(game, 'flag'), MINE_LABELS);
  });

  test('hitting a mine loses, shows the mines and marks wrong flags', async (t) => {
    const game = await loadGame(t);
    tile(game, [2, 2]).click();
    flag(game, [0, 0]);
    flag(game, [7, 7]);
    tile(game, [1, 1]).click();

    assert.ok(game.query('.face-button').classList.contains('dead'));
    assert.deepEqual(labelsWith(game, 'red'), ['1-1']);
    assert.deepEqual(labelsWith(game, 'mine'), MINE_LABELS);
    assert.deepEqual(labelsWith(game, 'not-flag'), ['7-7']);

    tile(game, [7, 6]).click();
    assert.ok(!tile(game, [7, 6]).classList.contains('active'), 'the finished board stops responding');
  });

  test('hitting a mine with one safe square left is only a loss', async (t) => {
    const game = await loadGame(t);
    // The flag keeps this one safe square closed while the rest of the board opens.
    flag(game, [0, 2]);
    tile(game, [7, 7]).click();
    assert.equal(labelsWith(game, 'active').length, 53);
    tile(game, [0, 0]).click();

    const face = game.query('.face-button');
    assert.ok(face.classList.contains('dead'));
    assert.ok(!face.classList.contains('sunglasses'), 'the win face stays hidden');
    assert.deepEqual(labelsWith(game, 'flag'), ['0-2'], 'the mines are not flagged as they are after a win');
  });

  test('right-clicking toggles a flag, protects the square and updates the mine count', async (t) => {
    const game = await loadGame(t);
    tile(game, [2, 2]).click();
    const event = flag(game, [1, 1]);
    assert.ok(event.defaultPrevented, 'the browser menu stays closed');
    assert.deepEqual(labelsWith(game, 'flag'), ['1-1']);
    assert.equal(display(game, '.mine-count-down'), '009');

    tile(game, [1, 1]).click();
    assert.ok(!game.query('.face-button').classList.contains('dead'), 'a flagged mine cannot go off');

    flag(game, [1, 1]);
    assert.deepEqual(labelsWith(game, 'flag'), []);
    assert.equal(display(game, '.mine-count-down'), '010');

    flag(game, [2, 2]);
    assert.deepEqual(labelsWith(game, 'flag'), [], 'an open square cannot be flagged');
  });

  test('a new board shows its mine count, at every difficulty and after a restart', async (t) => {
    const game = await loadGame(t);
    assert.equal(display(game, '.mine-count-down'), '010');
    game.setValue('select[name=difficulty]', 'intermediate');
    assert.equal(display(game, '.mine-count-down'), '040');
    game.setValue('select[name=difficulty]', 'expert');
    assert.equal(display(game, '.mine-count-down'), '099');

    flag(game, [0, 0]);
    assert.equal(display(game, '.mine-count-down'), '098');
    game.query('.face-button').click();
    assert.equal(display(game, '.mine-count-down'), '099');
  });

  test('the mine count stops at zero when there are more flags than mines', async (t) => {
    const game = await loadGame(t);
    const squares = tiles(game).slice(0, 12);
    squares.forEach((square) => game.fire(square, 'contextmenu'));
    assert.equal(display(game, '.mine-count-down'), '000');

    // Removing flags counts from the real total, not from the zero on display.
    squares.slice(0, 3).forEach((square) => game.fire(square, 'contextmenu'));
    assert.equal(display(game, '.mine-count-down'), '001');
  });

  test('clicking a number opens its neighbors once enough flags surround it', async (t) => {
    const game = await loadGame(t);
    tile(game, [0, 2]).click();
    assert.equal(tile(game, [0, 2]).dataset.value, '2');
    flag(game, [0, 1]);
    tile(game, [0, 2]).click();
    assert.deepEqual(labelsWith(game, 'active'), ['0-2'], 'one flag is not enough');

    flag(game, [1, 1]);
    tile(game, [0, 2]).click();
    assert.ok(tile(game, [1, 2]).classList.contains('active'));
    assert.ok(tile(game, [0, 3]).classList.contains('active'));
    assert.ok(!game.query('.face-button').classList.contains('dead'));
  });

  test('the timer runs during play and stops at the end', async (t) => {
    const game = await loadGame(t);
    game.tick(5000);
    assert.equal(display(game, '.time'), '000', 'it waits for the first click');

    tile(game, [2, 2]).click();
    game.tick(1200);
    assert.equal(display(game, '.time'), '001');

    tile(game, [0, 0]).click();
    game.tick(5000);
    assert.equal(display(game, '.time'), '001');
  });

  test('the timer keeps up with real time', async (t) => {
    const game = await loadGame(t);
    /** Plays on in small steps, because one long tick shows every poll the same final time. */
    const playFor = (seconds: number): void => {
      for (let step = 0; step < seconds * 10; step += 1) game.tick(100);
    };
    tile(game, [2, 2]).click();
    playFor(10);
    assert.equal(display(game, '.time'), '010');
    playFor(113);
    assert.equal(display(game, '.time'), '123');
  });

  test('the face looks surprised while a square is pressed, until the game ends', async (t) => {
    const game = await loadGame(t);
    const face = game.query('.face-button');
    game.fire(tile(game, [3, 3]), 'mousedown');
    assert.ok(face.classList.contains('o'));
    game.fire(tile(game, [3, 3]), 'mouseup');
    assert.ok(!face.classList.contains('o'));

    tile(game, [2, 2]).click();
    tile(game, [0, 0]).click();
    game.fire(face, 'mousedown');
    assert.ok(!face.classList.contains('o'));
  });

  test('the face button starts over', async (t) => {
    const game = await loadGame(t);
    tile(game, [2, 2]).click();
    game.tick(1200);
    tile(game, [0, 0]).click();
    game.query('.face-button').click();

    assert.equal(tiles(game).length, 64);
    assert.deepEqual(labelsWith(game, 'active'), []);
    assert.deepEqual(labelsWith(game, 'mine'), []);
    assert.equal(display(game, '.time'), '000');
    assert.ok(!game.query('.face-button').classList.contains('dead'));

    tile(game, [2, 2]).click();
    assert.equal(tile(game, [2, 2]).dataset.value, '3', 'the new board can be played');
  });

  test('changing the difficulty resizes the board, updates the URL and tells the parent page', async (t) => {
    const game = await loadGame(t);
    // jsdom delivers messages outside the fake clock. The first one reports the starting difficulty.
    const messages: unknown[] = [];
    const bothMessages = new Promise<void>((resolve) => {
      game.window.addEventListener('message', ({ data }) => {
        messages.push(data);
        if (messages.length === 2) resolve();
      });
    });

    game.setValue('select[name=difficulty]', 'intermediate');
    assert.equal(tiles(game).length, 256);
    assert.equal(game.window.location.search, '?difficulty=intermediate');
    assert.equal(game.query('ul.table').dataset.difficulty, 'intermediate');
    await bothMessages;
    assert.deepEqual(messages, ['difficulty=beginner', 'difficulty=intermediate']);
  });

  test('takes the difficulty from the URL, falling back to a beginner board', async (t) => {
    const url = 'http://localhost/example/minesweeper/?difficulty=';
    await t.test('expert', async (st) => {
      const game = await loadGame(st, { url: `${url}expert` });
      assert.equal(tiles(game).length, 576);
      assert.equal(game.query<HTMLSelectElement>('select').value, 'expert');
    });
    await t.test('unknown', async (st) => {
      const game = await loadGame(st, { url: `${url}impossible` });
      assert.equal(tiles(game).length, 64);
    });
  });
});

describe('minesweeper post', () => {
  const post = { goldenPath: '/posts/minesweeper/', script: 'posts/minesweeper.ts' };

  test('sizes the frame from the difficulty the game reports', async (t) => {
    const { fire, query, window } = await loadPage(t, post);
    const frame = query('#minesweeper-iframe');
    fire(window, 'message', { data: 'difficulty=expert' });
    assert.equal(frame.dataset.difficulty, 'expert');

    fire(window, 'message', { data: 'volume=11' });
    fire(window, 'message', { data: { difficulty: 'beginner' } });
    assert.equal(frame.dataset.difficulty, 'expert', 'unrelated messages are ignored');
  });
});
