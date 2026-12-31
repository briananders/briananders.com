import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';
import { installXhr } from './helpers/recording-xhr.mts';
import type { RecordedRequest } from './helpers/recording-xhr.mts';

const require = createRequire(import.meta.url);
const Module = require('node:module');
// Browserify turns imported stylesheets into strings; Node needs a stand-in.
Module._extensions['.scss'] = (mod: { exports: string }) => { mod.exports = ''; };

/**
 * Builds a movie fixture.
 */
function movie(title: string, details: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title,
    contentType: 'movie',
    imdbUrl: `https://www.imdb.com/title/${title}/`,
    image: { basename: title.toLowerCase(), width: 200, height: 300 },
    ...details,
  };
}

const MOVIES = [
  movie('Heat', { year: 1995, runtime: '2h 50m', contentRating: 'R', imdbRating: 8.3 }),
  movie('Alien', { year: 1979, runtime: '1h 57m', contentRating: 'R' }),
  movie('Bluey', { year: '2018', runtime: '7m', contentRating: 'TV-Y', contentType: 'tvSeries' }),
  movie('Coco', { year: 2017, runtime: '2h', contentRating: 'PG' }),
  movie('Dune', { runtime: '2h 35m' }),
  movie('Empty')
];

/**
 * Loads the ratings page with every request recorded.
 */
async function loadRatings(t: TestContext, search = ''): Promise<{ page: BrowserPage; requests: RecordedRequest[] }> {
  let requests: RecordedRequest[] = [];
  const page = await loadPage(t, {
    goldenPath: '/posts/imdb-ratings/',
    script: 'posts/imdb-ratings.ts',
    url: `http://localhost/posts/imdb-ratings/${search}`,
    setup: (window) => {
      requests = installXhr(window);
    },
  });
  return { page, requests };
}

/**
 * Returns the titles on screen, in order.
 */
function titles(page: BrowserPage): string[] {
  return [...page.document.querySelectorAll('#movies-grid h2')].map((heading) => {
    const [title] = (heading.textContent ?? '').split(' ');
    return title;
  });
}

describe('IMDb ratings', () => {
  test('shows a loading message until the ten star list arrives, oldest first', async (t) => {
    const { page, requests } = await loadRatings(t);
    assert.deepEqual(requests.map(({ method, url }) => [method, url]), [['GET', '/movies/rating-10.json']]);
    assert.equal(page.query('#movies-loading').style.display, 'block');

    requests[0].respond(200, MOVIES);
    assert.equal(page.query('#movies-loading').style.display, 'none');
    assert.deepEqual(titles(page), ['Alien', 'Heat', 'Coco', 'Bluey']);
    assert.equal(page.query('#movies-count').textContent, '4 results');
  });

  test('each card shows only the details it has', async (t) => {
    const { page, requests } = await loadRatings(t, '?sort=title-asc');
    requests[0].respond(200, MOVIES);
    const cards = [...page.document.querySelectorAll<HTMLAnchorElement>('.movie')];
    const heat = cards.find((card) => card.href.includes('Heat'));
    const dune = cards.find((card) => card.href.includes('Dune'));
    const bluey = cards.find((card) => card.href.includes('Bluey'));

    assert.equal(heat?.querySelector('.year-runtime')?.textContent, '(1995) · 2h 50m');
    assert.equal(heat?.querySelector('.ratings')?.textContent, 'R★ 8.3');
    assert.equal(heat?.querySelector('api-image')?.getAttribute('src'), '/movies/images/heat');
    assert.equal(heat?.querySelector('.content-type'), null);
    assert.equal(dune?.querySelector('.year-runtime')?.textContent, '2h 35m');
    assert.equal(dune?.querySelector('.ratings')?.textContent, '');
    assert.equal(bluey?.querySelector('.content-type')?.textContent, 'TV');
  });

  test('shows special characters in every field as plain text', async (t) => {
    const { page, requests } = await loadRatings(t);
    requests[0].respond(200, [movie('Ten "q" <b>&amp;</b>', {
      imdbUrl: 'https://www.imdb.com/title/"x"/?a=1&lt=2',
      image: { basename: 'ten"q"&lt', width: '20"0', height: '30"0' },
      year: '<i>1999</i>',
      runtime: '<i>2h</i>',
      contentRating: '<i>R</i>',
      imdbRating: '<i>8</i>',
    })]);
    const card = page.query<HTMLAnchorElement>('.movie');
    const poster = page.query('.movie api-image');

    assert.equal(poster.getAttribute('alt'), 'Ten "q" <b>&amp;</b> poster');
    assert.equal(poster.getAttribute('src'), '/movies/images/ten"q"&lt');
    assert.equal(poster.getAttribute('width'), '20"0');
    assert.equal(poster.getAttribute('height'), '30"0');
    assert.equal(poster.getAttribute('style'), '--poster-aspect-ratio: 20"0 / 30"0');
    assert.equal(card.getAttribute('href'), 'https://www.imdb.com/title/"x"/?a=1&lt=2');
    assert.equal(card.querySelector('h2')?.textContent?.trim(), 'Ten "q" <b>&amp;</b>');
    assert.equal(card.querySelector('.year-runtime')?.textContent, '(<i>1999</i>) · <i>2h</i>');
    assert.equal(card.querySelector('.ratings')?.textContent, '<i>R</i>★ <i>8</i>');
    assert.equal(card.querySelector('b, i'), null);
  });

  const orders: Array<[string, string[]]> = [
    ['title-asc', ['Alien', 'Bluey', 'Coco', 'Dune', 'Heat']],
    ['title-desc', ['Heat', 'Dune', 'Coco', 'Bluey', 'Alien']],
    ['year-desc', ['Bluey', 'Coco', 'Heat', 'Alien']],
    // Ratings outside the MPAA scale sort after NC-17.
    ['mpaa-asc', ['Coco', 'Heat', 'Alien', 'Bluey']],
    ['mpaa-desc', ['Bluey', 'Heat', 'Alien', 'Coco']],
    ['runtime-asc', ['Bluey', 'Alien', 'Coco', 'Dune', 'Heat']],
    ['runtime-desc', ['Heat', 'Dune', 'Coco', 'Alien', 'Bluey']]
  ];
  orders.forEach(([sortKey, expected]) => {
    test(`sorts by ${sortKey}, leaving out titles that lack the field`, async (t) => {
      const { page, requests } = await loadRatings(t);
      requests[0].respond(200, MOVIES);
      page.setValue('#sort-dropdown', sortKey);
      assert.deepEqual(titles(page), expected);
      assert.equal(page.window.location.search, `?sort=${sortKey}`);
      assert.equal(requests.length, 1, 'the loaded list is reused');
    });
  });

  test('the default sort keeps the URL clean', async (t) => {
    const { page } = await loadRatings(t, '?sort=year-desc');
    assert.equal(page.query<HTMLSelectElement>('#sort-dropdown').value, 'year-desc');
    page.setValue('#sort-dropdown', 'year-asc');
    assert.equal(page.window.location.search, '');
  });

  test('ignores an unknown sort in the URL', async (t) => {
    const { page } = await loadRatings(t, '?sort=budget-asc');
    assert.equal(page.query<HTMLSelectElement>('#sort-dropdown').value, 'year-asc');
  });

  test('filters by content type and counts one result in the singular', async (t) => {
    const { page, requests } = await loadRatings(t);
    requests[0].respond(200, MOVIES);
    page.setValue('#content-type-dropdown', 'tvSeries');
    assert.deepEqual(titles(page), ['Bluey']);
    assert.equal(page.query('#movies-count').textContent, '1 result');

    page.setValue('#content-type-dropdown', 'movies');
    assert.deepEqual(titles(page), ['Alien', 'Heat', 'Coco']);
  });

  test('requests another rating and replaces the list', async (t) => {
    const { page, requests } = await loadRatings(t);
    requests[0].respond(200, MOVIES);
    page.setValue('#rating-dropdown', '7');
    assert.equal(requests[1].url, '/movies/rating-7.json');
    assert.deepEqual(titles(page), [], 'the old list is cleared while loading');

    requests[1].respond(200, [movie('Jaws', { year: 1975 })]);
    assert.deepEqual(titles(page), ['Jaws']);
  });

  test('a slow answer for an earlier rating never replaces the latest one', async (t) => {
    const { page, requests } = await loadRatings(t);
    page.setValue('#rating-dropdown', '7');
    requests[0].respond(200, MOVIES);
    assert.deepEqual(titles(page), [], 'the earlier list is ignored');
    assert.equal(page.query('#movies-loading').style.display, 'block', 'the latest list is still loading');

    requests[1].respond(200, [movie('Jaws', { year: 1975 })]);
    assert.deepEqual(titles(page), ['Jaws']);
  });

  test('a slow answer never replaces a list shown from memory', async (t) => {
    const { page, requests } = await loadRatings(t);
    requests[0].respond(200, MOVIES);
    page.setValue('#rating-dropdown', '7');
    page.setValue('#rating-dropdown', '10');
    requests[1].respond(200, [movie('Jaws', { year: 1975 })]);
    assert.deepEqual(titles(page), ['Alien', 'Heat', 'Coco', 'Bluey']);
  });

  const failures: Array<[string, (request: RecordedRequest) => void]> = [
    ['an HTTP error', (request) => request.respond(404, 'Not found')],
    ['malformed JSON', (request) => request.respond(200, '<html>')],
    ['a dropped connection', (request) => request.fail()]
  ];
  failures.forEach(([name, answer]) => {
    test(`${name} shows an error, and changing a filter tries again`, async (t) => {
      const { page, requests } = await loadRatings(t);
      answer(requests[0]);
      assert.equal(page.query('#movies-grid .error').textContent, 'Failed to load. Please try again.');
      assert.equal(page.query('#movies-loading').style.display, 'none');

      page.setValue('#content-type-dropdown', 'movies');
      requests.at(-1)?.respond(200, MOVIES);
      assert.deepEqual(titles(page), ['Alien', 'Heat', 'Coco']);
    });

    test(`${name} for an earlier rating leaves the latest list alone`, async (t) => {
      const { page, requests } = await loadRatings(t);
      page.setValue('#rating-dropdown', '7');
      requests[1].respond(200, [movie('Jaws', { year: 1975 })]);
      answer(requests[0]);
      assert.deepEqual(titles(page), ['Jaws']);
      assert.equal(page.document.querySelector('#movies-grid .error'), null);

      page.setValue('#sort-dropdown', 'title-asc');
      assert.equal(requests.length, 2, 'the latest list is still in memory');
    });
  });
});
