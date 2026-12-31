import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { DOMWindow } from 'jsdom';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

const DICTIONARY_URL = '/data/wordscapes-words.json';
const WORDS = ['tea', 'at', 'team', 'eat', 'meat', 'tee', 'steam', 'ate'];
const page = { goldenPath: '/posts/wordscapes-solver/', script: 'posts/wordscapes-solver.ts' };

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

/** Loads the solver with its dictionary already in place. */
async function loadSolver(t: TestContext, words = WORDS): Promise<BrowserPage> {
  const solver = await loadPage(t, { ...page, setup: (window) => stubDictionary(window, words) });
  solver.tick(1);
  return solver;
}

/** Enters letters and submits the form, returning the submit event. */
function solve({ fire, query, setValue }: BrowserPage, letters: string): Event {
  setValue('#input', letters);
  return fire(query('#form'), 'submit');
}

/** Returns each heading with the words listed under it. */
function resultGroups({ document }: BrowserPage): Array<[string, string]> {
  return [...document.querySelectorAll('#results h3')].map((heading) => [
    heading.textContent,
    heading.nextElementSibling?.textContent.trim() ?? ''
  ]);
}

describe('wordscapes solver', () => {
  test('groups the words the letters can spell by length, longest first and alphabetical', async (t) => {
    const solver = await loadSolver(t);
    const event = solve(solver, 'aemt');

    assert.ok(event.defaultPrevented, 'submitting must not reload the page');
    assert.deepEqual(resultGroups(solver), [
      ['4 Letter Words', 'meat, team'],
      ['3 Letter Words', 'ate, eat, tea']
    ]);
  });

  test('gives each group one paragraph, with no empty ones', async (t) => {
    const solver = await loadSolver(t);
    solve(solver, 'aemt');
    const paragraphs = [...solver.document.querySelectorAll('#results p')].map((p) => p.textContent.trim());
    assert.deepEqual(paragraphs, ['meat, team', 'ate, eat, tea']);
  });

  test('uses each letter only as often as it was entered', async (t) => {
    const solver = await loadSolver(t);
    solve(solver, 'te');
    assert.deepEqual(resultGroups(solver), []);
    solve(solver, 'tee');
    assert.deepEqual(resultGroups(solver), [['3 Letter Words', 'tee']]);
  });

  test('ignores the case of the letters and of the dictionary', async (t) => {
    await t.test('uppercase letters', async (st) => {
      const solver = await loadSolver(st);
      solve(solver, 'TEe');
      assert.deepEqual(resultGroups(solver), [['3 Letter Words', 'tee']]);
    });
    await t.test('uppercase dictionary', async (st) => {
      const solver = await loadSolver(st, ['TEE', 'TEA']);
      solve(solver, 'tee');
      assert.deepEqual(resultGroups(solver), [['3 Letter Words', 'TEE']]);
    });
  });

  test('clears old results when nothing matches', async (t) => {
    const solver = await loadSolver(t);
    solve(solver, 'aemt');
    solve(solver, 'zzz');
    assert.equal(solver.query('#results').innerHTML, '');
  });

  test('solves on Enter but not on other keys', async (t) => {
    const solver = await loadSolver(t);
    const input = solver.query('#input');
    solver.setValue('#input', 'eat');
    solver.fire(input, 'keydown', { key: 't' });
    assert.deepEqual(resultGroups(solver), []);
    solver.fire(input, 'keydown', { key: 'Enter' });
    assert.deepEqual(resultGroups(solver), [['3 Letter Words', 'ate, eat, tea']]);
  });

  test('does not request the dictionary on a page without the form', async (t) => {
    let requests = 0;
    await loadPage(t, {
      script: page.script,
      body: '<div id="results"></div>',
      setup: (window) => {
        Object.assign(window, { XMLHttpRequest: function countRequest() { requests += 1; } });
      },
    });
    assert.equal(requests, 0);
  });
});
