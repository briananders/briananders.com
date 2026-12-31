import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const ROLL_MS = 1000;
const page = { goldenPath: '/posts/yahtzee/', script: 'posts/yahtzee.ts' };

/** A loaded game whose dice land on chosen faces. */
interface YahtzeeGame extends BrowserPage {
  /** Rolls the dice that aren't held, which take these faces in order. */
  roll: (...faces: number[]) => void;
}

/** Loads the game with dice the test controls. */
async function loadGame(t: TestContext): Promise<YahtzeeGame> {
  let faces = [1];
  let next = 0;
  /** Cycles through the chosen faces, so every animation frame shows the same roll. */
  const random = (): number => {
    const face = faces[next % faces.length];
    next += 1;
    return (face - 0.5) / 6;
  };
  const game = await loadPage(t, { ...page, random });
  return {
    ...game,
    roll: (...newFaces) => {
      faces = newFaces;
      next = 0;
      game.query('#roll').click();
      game.runFrames(2, ROLL_MS);
    },
  };
}

/** Returns the score shown in a row. */
function score({ query }: BrowserPage, row: string): string {
  return String(query(`#${row} .score`).innerText);
}

/** Returns the faces shown on the dice. */
function dice({ document }: BrowserPage): string {
  return [...document.querySelectorAll<HTMLElement>('#dice button')].map((die) => die.innerText).join('');
}

/** Returns how many rolls the page says are left. */
function rollsLeft({ query }: BrowserPage): string | null {
  return query('#roll').getAttribute('data-rolls-left');
}

const SCORING_CASES = [
  {
    name: 'a large straight also counts as a small one',
    faces: [2, 3, 4, 5, 6],
    scores: { 'small-straight': 30, 'large-straight': 40, wild: 20, 'three-kind': 0, 'full-house': 0, yahtzee: 0 },
  },
  {
    name: 'four in a row with a pair is only a small straight',
    faces: [3, 1, 2, 4, 3],
    scores: { 'small-straight': 30, 'large-straight': 0, wild: 13, threes: 6 },
  },
  {
    name: 'a gap breaks both straights',
    faces: [1, 2, 3, 5, 6],
    scores: { 'small-straight': 0, 'large-straight': 0, wild: 17 },
  },
  {
    name: 'three and two make a full house and three of a kind',
    faces: [6, 5, 6, 5, 6],
    scores: { 'full-house': 25, 'three-kind': 28, 'four-kind': 0, fives: 10, sixes: 18, yahtzee: 0 },
  },
  {
    name: 'four of a kind is not a full house',
    faces: [2, 2, 2, 2, 5],
    scores: { 'four-kind': 13, 'three-kind': 13, 'full-house': 0, twos: 8, yahtzee: 0 },
  },
  {
    name: 'two pairs score only their numbers and chance',
    faces: [1, 1, 4, 4, 6],
    scores: { ones: 2, fours: 8, wild: 16, 'three-kind': 0, 'four-kind': 0, 'full-house': 0 },
  },
  {
    name: 'five alike is a yahtzee',
    faces: [4, 4, 4, 4, 4],
    scores: { yahtzee: 50, 'four-kind': 20, 'three-kind': 20, 'full-house': 0, 'small-straight': 0 },
  }
];

describe('yahtzee', () => {
  SCORING_CASES.forEach(({ name, faces, scores }) => {
    test(`offers scores for the roll: ${name}`, async (t) => {
      const game = await loadGame(t);
      game.roll(...faces);
      assert.equal(dice(game), faces.join(''));
      Object.entries(scores).forEach(([row, expected]) => {
        assert.equal(score(game, row), String(expected), row);
      });
      assert.equal(score(game, 'total'), '0', 'nothing counts until it is chosen');
    });
  });

  test('keeps the dice moving for a second before scoring', async (t) => {
    const game = await loadGame(t);
    game.query('#roll').click();
    game.runFrames(1, ROLL_MS / 2);
    assert.equal(game.pendingFrames(), 1);
    assert.equal(rollsLeft(game), '3');

    game.runFrames(1, ROLL_MS / 2);
    assert.equal(game.pendingFrames(), 0);
    assert.equal(rollsLeft(game), '2');
  });

  test('allows three rolls a turn', async (t) => {
    const game = await loadGame(t);
    game.roll(1, 2, 3, 4, 5);
    game.roll(2, 2, 3, 4, 5);
    assert.ok(!game.query('#roll').classList.contains('locked'));
    game.roll(3, 2, 3, 4, 5);
    assert.equal(rollsLeft(game), '0');
    assert.equal(game.query('#score-board').getAttribute('data-rolls-left'), '0');
    assert.ok(game.query('#roll').classList.contains('locked'));

    game.roll(6, 6, 6, 6, 6);
    assert.equal(dice(game), '32345', 'a fourth roll is ignored');
  });

  test('held dice keep their faces until released', async (t) => {
    const game = await loadGame(t);
    game.roll(6, 1, 6, 2, 3);
    game.query('#die-0').click();
    game.query('#die-2').click();
    game.query('#die-4').click();
    game.query('#die-4').click();
    game.roll(5, 4, 5);
    assert.equal(dice(game), '65645');
  });

  test('holding every die does not use up a roll', async (t) => {
    const game = await loadGame(t);
    game.roll(6, 6, 6, 6, 6);
    [0, 1, 2, 3, 4].forEach((index) => game.query(`#die-${index}`).click());
    game.query('#roll').click();
    assert.equal(game.pendingFrames(), 0);
    assert.equal(rollsLeft(game), '2');
  });

  test('choosing a score keeps it and starts a new turn', async (t) => {
    const game = await loadGame(t);
    game.roll(6, 6, 6, 1, 1);
    game.query('#die-0').click();
    game.query('#sixes').click();

    assert.equal(score(game, 'kind-total'), '18');
    assert.equal(score(game, 'total'), '18');
    assert.equal(rollsLeft(game), '3');
    assert.ok(!game.query('#die-0').classList.contains('locked'), 'held dice are released');

    game.roll(6, 6, 6, 6, 6);
    assert.equal(score(game, 'sixes'), '18', 'a later roll does not change it');
    game.query('#sixes').click();
    assert.equal(score(game, 'total'), '18', 'it cannot be chosen twice');
    assert.equal(rollsLeft(game), '2', 'choosing it again does not end the turn');
  });

  test('a score of zero can be chosen and stays chosen', async (t) => {
    const game = await loadGame(t);
    game.roll(1, 2, 2, 3, 6);
    game.query('#yahtzee').click();
    game.roll(5, 5, 5, 5, 5);
    assert.equal(score(game, 'yahtzee'), '0');
  });

  test('scores cannot be chosen before rolling', async (t) => {
    const game = await loadGame(t);
    game.query('#wild').click();
    assert.ok(!game.query('#wild').classList.contains('locked'));
    game.roll(1, 2, 3, 4, 6);
    assert.equal(score(game, 'wild'), '16');
  });

  test('the bonus needs 63 points from the numbers', async (t) => {
    const game = await loadGame(t);
    const rows = ['threes', 'fours', 'fives', 'sixes', 'twos'];
    [3, 4, 5, 6, 2].forEach((face, index) => {
      // Three of each face, with two ones to fill the roll.
      game.roll(face, face, face, 1, 1);
      game.query(`#${rows[index]}`).click();
    });
    assert.equal(score(game, 'kind-total'), '60');
    assert.equal(score(game, 'bonus'), '0');

    game.roll(1, 1, 1, 2, 2);
    game.query('#ones').click();
    assert.equal(score(game, 'kind-total'), '63');
    assert.equal(score(game, 'bonus'), '35');
    assert.equal(score(game, 'total'), '98');
  });

  test('the grand total adds both halves of the card', async (t) => {
    const game = await loadGame(t);
    game.roll(1, 2, 3, 4, 5);
    game.query('#large-straight').click();
    game.roll(5, 5, 5, 5, 5);
    game.query('#yahtzee').click();
    game.roll(5, 5, 1, 2, 3);
    game.query('#fives').click();
    assert.equal(score(game, 'total'), '100');
    assert.equal(score(game, 'kind-total'), '10');
  });

  test('leaves a page without a full scorecard alone', async (t) => {
    const { pendingFrames, query } = await loadPage(t, {
      script: page.script, body: '<button id="roll">Roll</button><div id="dice"></div>',
    });
    query('#roll').click();
    assert.equal(pendingFrames(), 0);
    assert.equal(query('#roll').getAttribute('data-rolls-left'), null);
  });
});
