import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { DOMWindow } from 'jsdom';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const DICTIONARY_URL = '/data/five-letter-words.json';
const DEFAULT_WORDS = ['abcab', 'abcde', 'aaaaa', 'abcda', 'ababa'];
const LINE_HEIGHT = 50;
const page = { goldenPath: '/posts/wordle-solver-2/', script: 'posts/wordle-solver-2.ts' };

/** A loaded solver page, plus what it copied and alerted. */
interface SolverPage extends BrowserPage {
  copied: string[];
  alerts: string[];
}

/** Answers the dictionary request with a small word list, and any other URL with an empty one. */
function stubDictionary(window: DOMWindow, words: string[]): void {
  /** Stand-in request that responds as soon as the timers advance. */
  class DictionaryRequest extends window.EventTarget {
    responseText = '';

    url = '';

    /** Remembers the requested URL. */
    open(_method: string, url: string): void {
      this.url = url;
    }

    /** Responds on the next timer tick. */
    send(): void {
      const isDictionary = this.url === DICTIONARY_URL;
      this.responseText = JSON.stringify(words.filter(() => isDictionary));
      window.setTimeout(() => this.dispatchEvent(new window.Event('load')), 1);
    }
  }
  Object.assign(window, { XMLHttpRequest: DictionaryRequest });
}

/** Adds the layout, text and clipboard features jsdom lacks. */
function stubBrowserFeatures(window: DOMWindow, copied: string[], alerts: string[]): void {
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { value: LINE_HEIGHT });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get(this: HTMLElement) {
      return this.textContent;
    },
    set(this: HTMLElement, value: string) {
      this.textContent = value;
    },
  });
  // The clipboard API is only used in secure contexts.
  Object.defineProperty(window, 'isSecureContext', { value: true });
  Object.defineProperty(window.navigator, 'clipboard', {
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  /** Accepts observed rows; jsdom has no layout, so it never reports a resize. */
  class ResizeObserverStub {
    observe(): void {}
  }
  Object.assign(window, {
    alert: (message: string) => alerts.push(message),
    ResizeObserver: ResizeObserverStub,
  });
}

/** Loads the solver with a known dictionary that has already arrived. */
async function loadSolver(t: TestContext, words = DEFAULT_WORDS): Promise<SolverPage> {
  const copied: string[] = [];
  const alerts: string[] = [];
  const loaded = await loadPage(t, {
    ...page,
    setup: (window) => {
      stubDictionary(window, words);
      stubBrowserFeatures(window, copied, alerts);
    },
  });
  loaded.tick(1);
  return { ...loaded, copied, alerts };
}

/** Returns one letter box. */
function letterAt({ query }: BrowserPage, row: number, column: number): HTMLInputElement {
  return query<HTMLInputElement>(`#letter-${row}-${column}`);
}

/** Presses a key in one letter box. */
function press(solver: BrowserPage, row: number, column: number, key: string): Event {
  return solver.fire(letterAt(solver, row, column), 'keydown', { key });
}

/**
 * Types a guess into a row and marks each letter: `g` for green, `y` for yellow, `-` for gray.
 */
function enterGuess(solver: BrowserPage, row: number, word: string, marks: string): void {
  const states: Record<string, string> = { g: 'correct', y: 'close', '-': 'wrong' };
  [...word].forEach((letter, column) => {
    press(solver, row, column, letter);
    solver.query(`#${states[marks[column]]}-${row}-${column}`).click();
  });
}

/** Returns the letters in a row. */
function rowText(solver: BrowserPage, row: number): string {
  return [0, 1, 2, 3, 4].map((column) => letterAt(solver, row, column).value).join('');
}

/** Returns the text of every suggestion in a results panel. */
function suggestions({ document }: BrowserPage, panel = '#options'): string[] {
  return [...document.querySelectorAll(`${panel} span`)].map((span) => span.textContent);
}

/** Returns the suggested words without their scores. */
function suggestedWords(solver: BrowserPage, panel?: string): string[] {
  return suggestions(solver, panel).map((text) => text.split(' ')[0]);
}

describe('wordle solver with letter frequencies', () => {
  test('typing fills a box in upper case and moves to the next one', async (t) => {
    const solver = await loadSolver(t);
    const event = press(solver, 0, 0, 'c');

    assert.equal(letterAt(solver, 0, 0).value, 'C');
    assert.equal(solver.document.activeElement?.id, 'letter-0-1');
    assert.ok(event.defaultPrevented, 'the browser must not type the letter a second time');

    letterAt(solver, 0, 4).focus();
    press(solver, 0, 4, 'e');
    assert.equal(solver.document.activeElement?.id, 'letter-0-4', 'the last box keeps focus');
  });

  test('typing over a marked letter resets its mark', async (t) => {
    const solver = await loadSolver(t);
    enterGuess(solver, 0, 'c', 'g');
    assert.equal(letterAt(solver, 0, 0).dataset.state, 'correct');

    press(solver, 0, 0, 'd');
    assert.equal(letterAt(solver, 0, 0).value, 'D');
    assert.equal(letterAt(solver, 0, 0).dataset.state, 'wrong');
    assert.equal(solver.query<HTMLInputElement>('#wrong-0-0').checked, true);
    assert.equal(solver.query<HTMLInputElement>('#correct-0-0').checked, false);
  });

  test('digits are rejected', async (t) => {
    const solver = await loadSolver(t);
    press(solver, 0, 0, '7');
    assert.equal(letterAt(solver, 0, 0).value, '');
  });

  test('arrow keys move between boxes and backspace clears on the way back', async (t) => {
    const solver = await loadSolver(t);
    enterGuess(solver, 0, 'cra', '-y-');
    letterAt(solver, 0, 0).focus();

    press(solver, 0, 0, 'ArrowRight');
    assert.equal(solver.document.activeElement?.id, 'letter-0-1');
    press(solver, 0, 1, 'ArrowLeft');
    assert.equal(solver.document.activeElement?.id, 'letter-0-0');
    press(solver, 0, 0, 'ArrowLeft');
    assert.equal(solver.document.activeElement?.id, 'letter-0-0', 'the first box keeps focus');
    assert.equal(rowText(solver, 0), 'CRA');

    press(solver, 0, 1, 'Backspace');
    assert.equal(rowText(solver, 0), 'CA');
    assert.equal(letterAt(solver, 0, 1).dataset.state, 'wrong');
    assert.equal(solver.document.activeElement?.id, 'letter-0-0');
  });

  test('keys that type no letter leave the box and its mark alone', async (t) => {
    const solver = await loadSolver(t);
    enterGuess(solver, 0, 'c', 'g');
    const box = letterAt(solver, 0, 0);
    box.focus();

    ['Tab', 'Shift', 'Control', 'Meta', 'Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'Home', 'F5'].forEach((key) => {
      const event = press(solver, 0, 0, key);
      assert.equal(box.value, 'C', key);
      assert.equal(box.dataset.state, 'correct', key);
      assert.equal(event.defaultPrevented, false, `${key} still does its usual job`);
    });
    ['7', ' ', '-'].forEach((key) => {
      const event = press(solver, 0, 0, key);
      assert.equal(box.value, 'C', key);
      assert.ok(event.defaultPrevented, `"${key}" is not typed next to the letter`);
    });
    ['ctrlKey', 'metaKey'].forEach((modifier) => {
      const event = solver.fire(box, 'keydown', { key: 'r', [modifier]: true });
      assert.equal(box.value, 'C', modifier);
      assert.equal(event.defaultPrevented, false, 'browser shortcuts still work');
    });
    assert.equal(solver.document.activeElement?.id, 'letter-0-0');
  });

  test('delete clears a box in place, and so do on-screen keyboards that hide which key was pressed', async (t) => {
    const solver = await loadSolver(t);
    ['Delete', 'Unidentified', 'Process'].forEach((key) => {
      enterGuess(solver, 0, 'c', 'g');
      letterAt(solver, 0, 0).focus();
      const event = press(solver, 0, 0, key);
      assert.equal(letterAt(solver, 0, 0).value, '', key);
      assert.equal(letterAt(solver, 0, 0).dataset.state, 'wrong', key);
      assert.equal(event.defaultPrevented, false, `${key} can still type its letter`);
      assert.equal(solver.document.activeElement?.id, 'letter-0-0', key);
    });
  });

  test('the board grows one row past the last full row, up to six rows', async (t) => {
    const solver = await loadSolver(t);
    const { height } = solver.query('#board').style;
    assert.equal(height, `${LINE_HEIGHT}px`);

    enterGuess(solver, 0, 'cran', '----');
    assert.equal(solver.query('#board').style.height, `${LINE_HEIGHT}px`, 'four letters are not a full row');
    enterGuess(solver, 0, 'crane', '-----');
    assert.equal(solver.query('#board').style.height, `${2 * LINE_HEIGHT}px`);
    enterGuess(solver, 5, 'crane', '-----');
    assert.equal(solver.query('#board').style.height, `${6 * LINE_HEIGHT}px`);
  });

  test('clear empties the board, resets the marks and shrinks it', async (t) => {
    const solver = await loadSolver(t);
    enterGuess(solver, 0, 'crane', 'gy---');
    solver.query('#clear').click();

    assert.equal(rowText(solver, 0), '');
    assert.equal(solver.document.querySelectorAll('.letter:not([data-state=wrong])').length, 0);
    assert.equal(solver.query<HTMLInputElement>('#wrong-0-0').checked, true);
    assert.equal(solver.query('#board').style.height, `${LINE_HEIGHT}px`);
  });

  test('warns when two rows mark different letters correct in the same place', async (t) => {
    const solver = await loadSolver(t);
    enterGuess(solver, 0, 'c', 'g');
    enterGuess(solver, 1, 'c', 'g');
    solver.query('#submit').click();
    assert.deepEqual(solver.alerts, [], 'repeating the same letter is fine');

    enterGuess(solver, 1, 'b', 'g');
    solver.query('#submit').click();
    assert.ok(solver.alerts.length > 0);
    assert.match(solver.alerts[0], /same position: B and C/);
  });

  test('counts how many candidate words contain each letter, most common first', async (t) => {
    const solver = await loadSolver(t);
    solver.query('#submit').click();
    assert.equal(solver.query('#letter-frequency').textContent, 'A: 5, B: 4, C: 3, D: 2, E: 1');
  });

  test('ranks words by common letters, with a bonus for five different ones', async (t) => {
    const solver = await loadSolver(t);
    solver.query('#submit').click();

    // Letters score 5 (A) down to 1 (E), each repeat costs 1, and all-different adds 100.
    assert.deepEqual(suggestions(solver), [
      'Abcde (115)', 'Abcda (13)', 'Abcab (10)', 'Ababa (6)', 'Aaaaa (1)'
    ]);
    assert.equal(solver.query('#results-count').textContent, '5');
  });

  test('scores equally common letters the same, without treating them as repeats', async (t) => {
    // A to E are each in two words and score 2. F to J are each in one and score 1.
    const solver = await loadSolver(t, ['abcde', 'edcba', 'fghij']);
    solver.query('#submit').click();
    assert.deepEqual([...suggestions(solver)].sort(), ['Abcde (110)', 'Edcba (110)', 'Fghij (105)']);
    assert.equal(suggestions(solver).at(-1), 'Fghij (105)');
  });

  test('scores untried words from a lowercase dictionary', async (t) => {
    const solver = await loadSolver(t);
    solver.query('#submit').click();
    // Nothing has been tried yet, so both lists hold the same words with the same scores.
    assert.deepEqual(suggestions(solver, '#untried-letters'), [
      'Abcde (115)', 'Abcda (13)', 'Abcab (10)', 'Ababa (6)', 'Aaaaa (1)'
    ]);
  });

  test('narrows candidates and their letter counts with the board', async (t) => {
    const solver = await loadSolver(t, ['crane', 'crate', 'trace', 'moldy']);
    enterGuess(solver, 0, 'crane', 'ggg-g');
    solver.query('#submit').click();
    assert.deepEqual(suggestedWords(solver), ['Crate']);
    assert.equal(solver.query('#results-count').textContent, '1');
    const counts = solver.query('#letter-frequency').textContent.split(', ');
    assert.deepEqual(counts.sort(), ['A: 1', 'C: 1', 'E: 1', 'R: 1', 'T: 1']);

    solver.query('#clear').click();
    enterGuess(solver, 0, 'c', 'y');
    solver.query('#submit').click();
    assert.deepEqual(suggestedWords(solver), ['Trace'], 'C is in the word but not first');
  });

  test('a gray copy of a marked letter only rules out its own place', async (t) => {
    const solver = await loadSolver(t, ['crane', 'grape', 'crank', 'erase', 'other', 'rebel']);
    enterGuess(solver, 0, 'eerie', '--y-g');
    solver.query('#submit').click();
    assert.deepEqual(suggestedWords(solver).sort(), ['Crane', 'Grape'], 'E is last, but not first or second');

    solver.query('#clear').click();
    enterGuess(solver, 0, 'eerie', 'y-y--');
    solver.query('#submit').click();
    assert.deepEqual(suggestedWords(solver), ['Other'], 'E is third or fourth');
  });

  test('suggests words made only of letters not yet tried', async (t) => {
    const solver = await loadSolver(t, ['crane', 'crate', 'moldy', 'pious', 'plumb']);
    enterGuess(solver, 0, 'crane', 'ggg-g');
    solver.query('#submit').click();
    assert.deepEqual(
      suggestedWords(solver, '#untried-letters').sort(),
      ['Moldy', 'Pious', 'Plumb'],
    );
    assert.equal(solver.query('#untried-results-count').textContent, '3');

    enterGuess(solver, 1, 'moldy', '-----');
    solver.query('#submit').click();
    assert.deepEqual(suggestedWords(solver, '#untried-letters'), []);
    assert.equal(solver.query('#untried-results-count').textContent, '0');
  });

  test('clicking a word in either list fills the first empty row and shows a brief notice', async (t) => {
    const solver = await loadSolver(t, ['crate', 'moldy']);
    const toast = solver.query('toast-notification');
    enterGuess(solver, 0, 'crane', 'ggg-g');
    solver.query('#submit').click();

    solver.query('#options').click();
    assert.equal(rowText(solver, 1), '', 'clicking between words does nothing');

    solver.query('#options span').click();
    solver.query('#untried-letters span').click();
    assert.equal(rowText(solver, 0), 'CRANE');
    assert.equal(rowText(solver, 1), 'CRATE');
    assert.equal(rowText(solver, 2), 'MOLDY');
    assert.equal(solver.copied.length, 2);
    assert.match(solver.copied[0], /^Crate/);
    assert.ok(toast.classList.contains('animate'));
    solver.tick(1500);
    assert.ok(!toast.classList.contains('animate'));
  });

  test('does not request the dictionary on a page without a board', async (t) => {
    let requests = 0;
    await loadPage(t, {
      script: page.script,
      body: '<div id="options"></div>',
      setup: (window) => {
        Object.assign(window, { XMLHttpRequest: function countRequest() { requests += 1; } });
      },
    });
    assert.equal(requests, 0);
  });
});
