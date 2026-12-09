import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const ejs = require('ejs');

// ── Browser globals ───────────────────────────────────────────────────────────
// The dashboard modules touch `document`/`window` only when called, so one
// JSDOM window is installed up front and its document reset per test.

const dom = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://example.com/posts/last-fm-scrobbles/' });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  Event: window.Event,
  URL: window.URL,
  URLSearchParams: window.URLSearchParams,
});
window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;

// jsdom has no <dialog> behaviour. Model the parts the dashboard relies on;
// Escape-to-close is native browser behaviour and is not simulated here.
window.HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
window.HTMLDialogElement.prototype.close = function close() {
  if (!this.hasAttribute('open')) return;
  this.removeAttribute('open');
  this.dispatchEvent(new window.Event('close'));
};

const data = require('../src/ts/_modules/last-fm/data.ts');
const stats = require('../src/ts/_modules/last-fm/stats.ts');
const format = require('../src/ts/_modules/last-fm/format.ts');
const { niceScale, yearlyTopBandsTable } = require('../src/ts/_modules/last-fm/charts.ts');
const dashboard = require('../src/ts/_modules/last-fm/dashboard.ts');

const partial = readFileSync(new URL('../src/partials/last-fm-dashboard.ejs', import.meta.url), 'utf8');

// ── Fixtures ────────────────────────────────────────────────────────────────────

interface ArtistFixture {
  name: string;
  count: number;
  image: string;
}

interface AlbumFixture {
  artist: string;
  album: string;
  count: number;
  artistImage: string;
  albumImage: string;
}

interface RollingWindowEntry {
  key: string;
  label: string;
}

interface FocusBandEntry {
  key: string;
  value: number;
  share: number;
}

interface MoverEntry {
  name: string;
  delta: number;
  isNew?: boolean;
  dropped?: boolean;
  now: number;
}

interface SeriesPoint {
  month: string;
  value: number;
}

/**
 * Builds an artist fixture entry for Last.fm report tests.
 */
const artist = (name: string, count: number, image = `img-${name}`): ArtistFixture => ({ name, count, image });

/**
 * Builds an album fixture entry for Last.fm report tests.
 */
const album = (artistName: string, albumName: string, count: number): AlbumFixture => ({
  artist: artistName, album: albumName, count, artistImage: 'a', albumImage: `cover-${albumName}`,
});

/**
 * Builds a Last.fm period report fixture.
 */
const report = (
  period: string,
  total: number,
  artists: ArtistFixture[],
  albums: AlbumFixture[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  period, totalScrobbles: total, artists, albums, ...extra,
});

const FIXTURES: Record<string, unknown> = {
  'reports/last_updated.json': { datetime: '2024-06-15T12:00:00Z', epoch: 1718452800 },
  'reports/index.json': {
    reports: {
      'all-time': [{ filename: 'all_time.json', type: 'all-time', label: 'All Time' }],
      rolling: (data.ROLLING_WINDOWS as RollingWindowEntry[]).map((w, i) => ({
        filename: `rolling_${w.key}.json`, type: 'rolling', label: w.label, sortOrder: i,
      })),
      year: [2024, 2023, 2022].map((y) => ({
        filename: `year_${y}.json`, type: 'year', year: y, label: String(y),
      })),
      month: ['2024-06', '2024-05'].map((m) => ({
        filename: `month_${m}.json`, type: 'month', label: format.monthLabel(m, true),
      })),
    },
  },
  'reports/year_totals.json': {
    years: [{ year: 2024, total: 150 }, { year: 2022, total: 90 }, { year: 2023, total: 120 }],
  },
  'reports/all_time.json': report(
    'all-time',
    360,
    [artist('Coheed and Cambria', 120), artist('The Mars Volta', 60)],
    [album('Coheed and Cambria', 'In Keeping Secrets', 50)],
  ),
  'reports/year_2024.json': report(
    '2024',
    150,
    [artist('Underoath', 50), artist('Coheed and Cambria', 30)],
    [album('Underoath', 'Define the Great Line', 25)],
  ),
  'reports/year_2023.json': report(
    '2023',
    120,
    [artist('Coheed and Cambria', 60), artist('Paul Simon', 20)],
    [album('Paul Simon', 'Graceland', 18)],
  ),
  'reports/year_2022.json': report('2022', 90, [artist('Paul Simon', 45)], [album('Paul Simon', 'Graceland', 30)]),
  'reports/month_2024-06.json': report(
    '2024-06',
    40,
    [artist('Nine Inch Nails', 20)],
    [album('Nine Inch Nails', 'The Fragile', 12)],
  ),
  'reports/month_2024-05.json': report('2024-05', 31, [artist('Underoath', 10)], [album('Underoath', 'Erase Me', 9)]),
  'trends/years/2022.json': { year: 2022, months: [{ month: '2022-03', count: 90 }] },
  'trends/years/2023.json': { year: 2023, months: [{ month: '2023-01', count: 70 }, { month: '2023-07', count: 50 }] },
  'trends/years/2024.json': { year: 2024, months: [{ month: '2024-05', count: 31 }, { month: '2024-06', count: 40 }] },
  'trends/artists/underoath.json': {
    artist: 'Underoath',
    months: [{ month: '2023-02', count: 5 }, { month: '2024-05', count: 10 }],
    totalScrobbles: 15,
  },
  'trends/artists/coheed-and-cambria.json': {
    artist: 'Coheed and Cambria',
    months: [{ month: '2023-01', count: 60 }, { month: '2024-05', count: 30 }],
    totalScrobbles: 90,
  },
  'trends/albums/paul-simon/graceland.json': {
    artist: 'Paul Simon',
    album: 'Graceland',
    months: [{ month: '2022-03', count: 30 }, { month: '2023-07', count: 18 }],
    totalScrobbles: 48,
  },
};
(data.ROLLING_WINDOWS as RollingWindowEntry[]).forEach((w) => {
  let startDate = '2024-05-16';
  if (w.key === 'last-12-months') {
    startDate = '2023-06-16';
  } else if (w.key === 'last-90-days') {
    startDate = '2024-03-17';
  } else if (w.key === 'last-5-years') {
    // Starts before the 24-month timeline, so the timeline has to stretch back.
    startDate = '2019-06-16';
  }
  const extraAlbums = Array.from({ length: 11 }, (_, idx) => album(`Band ${idx + 2}`, `Record ${idx + 2}`, 15 - idx));
  FIXTURES[`reports/rolling_${w.key}.json`] = report(
    w.key,
    100,
    [artist('Underoath', 40), artist('The Beatles', 10)],
    [album('Underoath', 'Voyeurist', 20), ...extraAlbums],
    {
      // Real day spans for rolling windows so pace scaling is exercised accurately.
      startDate, endDate: '2024-06-15', label: w.label,
    },
  );
});

let requests: string[] = [];
Object.assign(globalThis, {
  fetch: (url: string) => {
    requests.push(url);
    const key = url.replace(data.BASE_URL, '');
    if (!(key in FIXTURES)) {
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('404')) });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(JSON.parse(JSON.stringify(FIXTURES[key]))),
    });
  },
});

/** Lets queued fetch promises and their render callbacks run. */
const settle = async (rounds = 12): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => { setTimeout(resolve, 0); });
};

/**
 * Renders the real dashboard partial into the page and boots it.
 */
const mount = async (search = ''): Promise<void> => {
  window.history.replaceState(null, '', `/music/listening-history/${search}`);
  document.body.innerHTML = ejs.render(partial, {});
  data.clearCache();
  requests = [];
  dashboard.init();
  await settle();
};

/**
 * Queries a single element from the test document.
 */
const $ = <T extends Element = HTMLElement>(selector: string): T | null => document.querySelector(selector) as T | null;

/**
 * Queries a required element from the test document and asserts it exists.
 */
const $req = <T extends Element = HTMLElement>(selector: string): T => {
  const found = document.querySelector(selector);
  assert.ok(found, `expected element matching ${selector}`);
  return found as T;
};

/**
 * Queries all matching elements from the test document as an array.
 */
const $$ = <T extends Element = HTMLElement>(selector: string): T[] => [
  ...document.querySelectorAll(selector)
] as T[];

// ── data.ts ─────────────────────────────────────────────────────────────────────

describe('last-fm data', () => {
  test('slugify matches the pipeline’s trend file names', () => {
    // Every pair below was checked against the live /last-fm-history/trends/ files.
    const cases = {
      'Paul McCartney & Wings': 'paul-mccartney-wings',
      'Panic! at the Disco': 'panic-at-the-disco',
      'blink-182': 'blink-182',
      'Simon & Garfunkel': 'simon-garfunkel',
      'Heaven :x: Hell': 'heaven-x-hell',
      'The Beatles (The White Album)': 'the-beatles-the-white-album',
      "All's Well That Ends Well": 'alls-well-that-ends-well',
      'Everything You’ve Come To Expect': 'everything-youve-come-to-expect',
      'Folie à deux': 'folie-deux',
      '…Like Clockwork': 'like-clockwork',
      'Brilliant Adventure (1992 – 2001)': 'brilliant-adventure-1992-2001',
      'The 7” Singles': 'the-7-singles',
    };
    Object.entries(cases).forEach(([name, slug]) => assert.equal(data.slugify(name), slug, name));
  });

  test('trendPath builds artist, album, and year paths', () => {
    assert.equal(data.trendPath({ kind: 'artist', artist: 'Coheed and Cambria' }), 'artists/coheed-and-cambria');
    assert.equal(data.trendPath({ kind: 'album', artist: 'Tool', album: 'Ænima' }), 'albums/tool/nima');
    assert.equal(data.trendPath({ kind: 'year', year: 2024 }), 'years/2024');
  });

  test('parseTrendPath accepts the three trend shapes and rejects anything else', () => {
    assert.deepEqual(data.parseTrendPath('years/2023'), { kind: 'year', path: 'years/2023', year: 2023 });
    assert.equal(data.parseTrendPath('/artists/the-beatles').path, 'artists/the-beatles');
    assert.equal(data.parseTrendPath('albums/tool/nima').kind, 'album');
    assert.equal(data.parseTrendPath('../../etc/passwd'), null);
    assert.equal(data.parseTrendPath('albums/only-one-part'), null);
    assert.equal(data.parseTrendPath('years/99'), null);
    assert.equal(data.parseTrendPath(null), null);
  });

  test('periodSpan derives calendar spans and clips the period in progress', () => {
    const asOf = new Date('2026-09-29T19:00:00Z');
    const week = data.periodSpan({ period: '2026-W39' }, 'week', asOf);
    assert.equal(week.start.toISOString().slice(0, 10), '2026-09-21');
    assert.equal(week.end.toISOString().slice(0, 10), '2026-09-27');
    assert.equal(week.days, 7);
    assert.equal(week.partial, false, 'a finished week');
    assert.equal(data.periodSpan({ period: '2026-W40' }, 'week', asOf).partial, true, 'the week in progress');
    assert.equal(data.periodSpan({ period: '2026' }, 'year', asOf).partial, true);
    assert.equal(
      data.periodSpan({ startDate: '2026-08-30', endDate: '2026-09-29' }, 'rolling', asOf).partial,
      false,
      'rolling windows are always whole',
    );
    assert.equal(data.isoWeekStart(2021, 1).toISOString().slice(0, 10), '2021-01-04');
    assert.equal(data.isoWeekStart(2020, 53).toISOString().slice(0, 10), '2020-12-28');
    assert.equal(data.periodSpan({ period: '2026-09' }, 'month', asOf).days, 29, 'current month counts elapsed days');
    assert.equal(data.periodSpan({ period: '2024-02' }, 'month', asOf).days, 29, 'leap February');
    assert.equal(data.periodSpan({ period: '2025-Q4' }, 'quarter', asOf).days, 92);
    assert.equal(data.periodSpan({ period: '2025' }, 'year', asOf).days, 365);
    assert.equal(data.periodSpan({ startDate: '2026-08-30', endDate: '2026-09-29' }, 'rolling', asOf).days, 30);
    assert.equal(data.periodSpan({ period: 'all-time' }, 'all-time', asOf), null);
  });

  test('comparisonFor picks the previous period, the longer rolling window, or nothing', () => {
    const index = FIXTURES['reports/index.json'];
    assert.deepEqual(
      data.comparisonFor(index, 'year', '2024'),
      { filename: 'year_2023.json', label: '2023', type: 'year' },
    );
    assert.equal(data.comparisonFor(index, 'year', '2022'), null, 'oldest period has nothing earlier');
    assert.equal(data.comparisonFor(index, 'rolling', 'last-30-days').filename, 'rolling_last-12-months.json');
    assert.equal(data.comparisonFor(index, 'rolling', 'last-30-days').label, 'last 12 months');
    assert.equal(data.comparisonFor(index, 'rolling', 'last-2-years').type, 'all-time');
    assert.deepEqual(
      data.comparisonFor(index, 'rolling', 'last-5-years'),
      { filename: 'all_time.json', label: 'all time', type: 'all-time' },
      'the 5-year window is compared against all time',
    );
    assert.equal(data.comparisonFor(index, 'all-time', 'all-time'), null);
  });

  test('timelineRange covers 24 months and stretches back for overlapping longer selections', () => {
    const asOf = new Date('2026-12-09T00:00:00Z');
    const span = (start: string, end: string) => ({
      start: new Date(`${start}T00:00:00Z`),
      end: new Date(`${end}T00:00:00Z`),
    });
    const lastTwoYears = { start: '2025-01', end: '2026-12' };
    assert.deepEqual(dashboard.timelineRange(asOf, null), lastTwoYears, 'all time keeps 24 months');
    assert.deepEqual(dashboard.timelineRange(asOf, span('2026-09-10', '2026-12-09')), lastTwoYears);
    assert.deepEqual(
      dashboard.timelineRange(asOf, span('2021-12-09', '2026-12-09')),
      { start: '2021-12', end: '2026-12' },
      'the 5-year window is shown in full',
    );
    assert.deepEqual(
      dashboard.timelineRange(asOf, span('2024-01-01', '2024-12-31')),
      { start: '2025-01', end: '2026-12' },
      'a period that ends before the window does not stretch it',
    );
    assert.deepEqual(
      dashboard.timelineRange(new Date('2027-06-15T00:00:00Z'), span('2025-01-01', '2025-12-31')),
      { start: '2025-01', end: '2027-06' },
      'a year straddling the window start is shown whole',
    );
  });

  test('periodSlug strips type prefixes and extensions', () => {
    assert.equal(data.periodSlug('week_2026-W39.json', 'week'), '2026-W39');
    assert.equal(data.periodSlug('rolling_last-7-days.json', 'rolling'), 'last-7-days');
    assert.equal(data.periodSlug('all_time.json', 'all-time'), 'all-time');
  });
});

// ── stats.ts ────────────────────────────────────────────────────────────────────

describe('last-fm stats', () => {
  test('focusBands splits every scrobble into ordered bands', () => {
    const artists = Array.from({ length: 42 }, (_, i) => artist(`A${i}`, 50 - i));
    const r = report('x', 2000, artists, []);
    const bands: FocusBandEntry[] = stats.focusBands(r, 'artists');
    assert.deepEqual(bands.map((b) => b.key), ['top1', 'top5', 'top10', 'top50', 'rest']);
    assert.equal(bands[0].value, 50);
    assert.equal(bands.reduce((sum, b) => sum + b.value, 0), 2000);
    assert.ok(Math.abs(bands.reduce((sum, b) => sum + b.share, 0) - 1) < 1e-9);
    const emptyBands: FocusBandEntry[] = stats.focusBands(report('x', 0, [], []), 'albums');
    assert.equal(emptyBands.every((b) => b.share === 0), true);
  });

  test('movers ranks risers then fallers by change in share and flags entries/exits', () => {
    const now = report('now', 100, [artist('Up', 40), artist('Steady', 20), artist('Fresh', 10)], []);
    const before = report('before', 200, [artist('Steady', 40), artist('Up', 20), artist('Gone', 60)], []);
    const rows: MoverEntry[] = stats.movers(now, before, 8);
    // Steady holds 20% in both periods: no change, so not a mover.
    assert.deepEqual(rows.map((r) => r.name), ['Up', 'Fresh', 'Gone']);
    assert.ok(Math.abs(rows[0].delta - 0.3) < 1e-9, 'Up: 10% → 40%');
    const freshRow = rows.find((r) => r.name === 'Fresh');
    const goneRow = rows.find((r) => r.name === 'Gone');
    assert.ok(freshRow);
    assert.ok(goneRow);
    assert.equal(freshRow.isNew, true);
    assert.equal(goneRow.dropped, true);
    assert.equal(goneRow.now, 0);
    assert.equal(stats.movers(now, before, 2).length, 2);
  });

  test('newAlbums counts albums absent from the comparison list', () => {
    const now = report(
      'n',
      1,
      [],
      [album('Paul Simon', 'Graceland', 5), album('Underoath', 'Lost in the Sound of Separation', 4)],
    );
    const before = report('b', 1, [], [album('paul simon', 'GRACELAND', 9)]);
    assert.equal(stats.newAlbums(now, before), 1);
  });

  test('compareCounts pairs each item with its comparison count, or null outside the top list', () => {
    const now = report('n', 1, [artist('Blink-182', 500), artist('Pixies', 40)], [album('Paul Simon', 'Graceland', 5)]);
    const before = report('b', 1, [artist('blink-182', 480)], [album('PAUL SIMON', 'graceland', 9)]);
    assert.deepEqual(stats.compareCounts(now, before), [480, null], 'names match case-insensitively');
    assert.deepEqual(stats.compareCounts(now, before, 'albums'), [9]);
    // Rolling windows read the longer window as a pace: 480 over 365 days ≈ 39 per 30.
    assert.deepEqual(stats.compareCounts(now, before, 'artists', 30 / 365), [39, null]);
  });

  test('cutoff bounds an unlisted count; sumMonths totals a month range, zero included', () => {
    assert.equal(stats.cutoff(report('b', 1, [artist('A', 90), artist('B', 24)], [])), 24);
    assert.equal(stats.cutoff(report('b', 1, [], [])), 0);
    const months = [{ month: '2025-03', count: 40 }, { month: '2025-11', count: 33 }, { month: '2026-01', count: 9 }];
    assert.equal(stats.sumMonths(months, '2025-01', '2025-12'), 73);
    assert.equal(stats.sumMonths(months, '2026-04', '2026-06'), 0, 'not played that quarter');
  });

  test('fillMonths, trendFacts, and byYear build continuous series', () => {
    const series: SeriesPoint[] = stats.fillMonths(
      [{ month: '2023-11', count: 4 }, { month: '2024-02', count: 9 }],
      undefined,
      '2024-03',
    );
    assert.deepEqual(series.map((r) => r.month), ['2023-11', '2023-12', '2024-01', '2024-02', '2024-03']);
    assert.deepEqual(series.map((r) => r.value), [4, 0, 0, 9, 0]);
    assert.deepEqual(stats.trendFacts(series), {
      total: 13, peak: { month: '2024-02', value: 9 }, first: '2023-11', activeMonths: 2,
    });
    assert.deepEqual(stats.byYear(series), [{ year: 2023, value: 4 }, { year: 2024, value: 9 }]);
    assert.equal(stats.monthKey(new Date('2024-01-15T00:00:00Z'), -1), '2023-12');
    assert.equal(stats.monthKey(new Date('2024-01-15T00:00:00Z'), 23), '2025-12');
  });

  test('yearlyTopBands aggregates top-15 yearly placements and orders by years then average position', () => {
    const filler = Array.from({ length: 14 }, (_, idx) => artist(`Filler ${idx + 1}`, 20 - idx));
    const year2022 = report('2022', 500, [
      artist('He Is Legend', 120, 'hil-old'),
      artist('Emery', 100),
      ...filler.slice(0, 13),
      artist('Outside Top 15', 1)
    ], []);
    const year2023 = report('2023', 500, [
      artist('The Beatles', 150),
      artist('Emery', 110),
      artist('he is legend', 90, 'hil-new')
    ], []);
    const year2024 = report('2024', 500, [
      artist('Emery', 140),
      artist('The Beatles', 130)
    ], []);

    const bands = stats.yearlyTopBands([
      { year: 2024, report: year2024 },
      { year: 2022, report: year2022 },
      { year: 2023, report: year2023 }
    ], undefined, report('all-time', 1000, [artist('The Beatles', 950), artist('Emery', 420)], []));

    // Default limit is 15, so #15 is included and #16 must be excluded.
    assert.equal(bands.some((b: { name: string }) => b.name === 'Filler 13'), true);
    assert.equal(bands.some((b: { name: string }) => b.name === 'Outside Top 15'), false);

    // Emery: 3 yrs (avg 1.67) > The Beatles: 2 yrs (avg 1.5) > He Is Legend: 2 yrs (avg 2.0)
    assert.deepEqual(
      bands.slice(0, 3).map((b: { name: string }) => b.name),
      ['Emery', 'The Beatles', 'he is legend'],
    );
    assert.equal(bands[0].yearsCount, 3);
    assert.ok(Math.abs(bands[0].averagePosition - (5 / 3)) < 1e-9);
    assert.equal(bands[0].bestPosition, 1);
    assert.equal(bands[0].allTimeScrobbles, 420);
    assert.equal(bands[1].allTimeScrobbles, 950);
    assert.equal(bands[2].allTimeScrobbles, null);
    assert.deepEqual(
      bands[0].placements.map((p: { year: number; position: number }) => [p.year, p.position]),
      [[2022, 2], [2023, 2], [2024, 1]],
    );
    // Case-insensitive merge keeps the newest year's image.
    assert.equal(bands[2].image, 'hil-new');
    assert.equal(bands[2].yearsCount, 2);
    assert.equal(bands[2].averagePosition, 2);
  });

  test('sortYearlyTopBands supports years, average, all-time listens, and name without mutating', () => {
    const sample = [
      {
        name: 'Emery', yearsCount: 3, averagePosition: 5.0, bestPosition: 1, allTimeScrobbles: 300, placements: [],
      },
      {
        name: 'The Beatles',
        yearsCount: 3,
        averagePosition: 2.5,
        bestPosition: 1,
        allTimeScrobbles: 900,
        placements: [],
      },
      {
        name: 'Atreyu', yearsCount: 1, averagePosition: 1.0, bestPosition: 1, allTimeScrobbles: null, placements: [],
      },
      {
        name: 'Bayside', yearsCount: 2, averagePosition: 2.5, bestPosition: 2, allTimeScrobbles: 500, placements: [],
      }
    ];
    const snapshot = sample.map((b) => b.name);

    // Years descending: more years first, then lower (better) average position.
    assert.deepEqual(
      stats.sortYearlyTopBands(sample, 'years', 'descending').map((b: { name: string }) => b.name),
      ['The Beatles', 'Emery', 'Bayside', 'Atreyu'],
    );
    // Years ascending: fewer years first, ties still favor lower average position.
    assert.deepEqual(
      stats.sortYearlyTopBands(sample, 'years', 'ascending').map((b: { name: string }) => b.name),
      ['Atreyu', 'Bayside', 'The Beatles', 'Emery'],
    );
    // Average position ascending: #1.0 first, ties favor more years.
    assert.deepEqual(
      stats.sortYearlyTopBands(sample, 'average', 'ascending').map((b: { name: string }) => b.name),
      ['Atreyu', 'The Beatles', 'Bayside', 'Emery'],
    );
    // All-time descending: highest listens first, unknown (null) always last.
    assert.deepEqual(
      stats.sortYearlyTopBands(sample, 'allTime', 'descending').map((b: { name: string }) => b.name),
      ['The Beatles', 'Bayside', 'Emery', 'Atreyu'],
    );
    // All-time ascending: lowest known listens first, unknown (null) still last.
    assert.deepEqual(
      stats.sortYearlyTopBands(sample, 'allTime', 'ascending').map((b: { name: string }) => b.name),
      ['Emery', 'Bayside', 'The Beatles', 'Atreyu'],
    );
    // Name ascending: alphabetical.
    assert.deepEqual(
      stats.sortYearlyTopBands(sample, 'name', 'ascending').map((b: { name: string }) => b.name),
      ['Atreyu', 'Bayside', 'Emery', 'The Beatles'],
    );
    // Input array was not mutated.
    assert.deepEqual(sample.map((b) => b.name), snapshot);
  });

  test('yearlyTopAlbums aggregates top-15 yearly albums with all-time plays and sorts cleanly', () => {
    const filler = Array.from({ length: 14 }, (_, idx) => album(`Filler ${idx}`, `Album ${idx}`, 20 - idx));
    const y2022 = report('2022', 400, [], [
      album('Paul Simon', 'Graceland', 80),
      album('Underoath', 'Voyeurist', 60),
      ...filler.slice(0, 13),
      album('Excluded Band', 'Rank 16', 5)
    ]);
    const y2023 = report('2023', 400, [], [
      album('underoath', 'VOYEURIST', 95),
      album('Paul Simon', 'Graceland', 70)
    ]);
    const allTime = report('all-time', 2000, [], [album('Paul Simon', 'Graceland', 320)]);

    const albums = stats.yearlyTopAlbums(
      [{ year: 2023, report: y2023 }, { year: 2022, report: y2022 }],
      undefined,
      allTime,
    );

    assert.equal(albums.some((a: { album: string }) => a.album === 'Album 12'), true);
    assert.equal(albums.some((a: { album: string }) => a.album === 'Rank 16'), false);
    // Both have 2 years and avg 1.5; tiebreaks alphabetically ("Graceland" < "VOYEURIST").
    assert.deepEqual(albums.slice(0, 2).map((a: { album: string }) => a.album), ['Graceland', 'VOYEURIST']);
    assert.equal(albums[0].allTimeScrobbles, 320);
    assert.equal(albums[1].allTimeScrobbles, null);
    assert.deepEqual(
      albums[0].placements.map((p: { year: number; position: number }) => [p.year, p.position]),
      [[2022, 1], [2023, 2]],
    );
    assert.deepEqual(
      stats.sortYearlyTopAlbums(albums.slice(0, 2), 'allTime', 'descending').map((a: { album: string }) => a.album),
      ['Graceland', 'VOYEURIST'],
    );
  });
});

// ── format.ts + chart scale ──────────────────────────────────────────────────

describe('last-fm formatting', () => {
  test('numbers, deltas, and date ranges', () => {
    assert.equal(format.number(268699), '268,699');
    assert.equal(format.compact(950), '950');
    assert.equal(format.compact(37568), '37.6K');
    assert.equal(format.compact(268699), '269K');
    assert.equal(format.signedPercent(1.16), '+116%');
    assert.equal(format.signedPercent(-0.04), '−4%');
    assert.equal(format.signedPercent(0.001), '±0%');
    assert.equal(format.signedPoints(-0.174), '−17.4 pts');
    const span = { start: new Date('2025-12-29T00:00:00Z'), end: new Date('2026-01-04T00:00:00Z') };
    assert.equal(format.dateRange(span), 'Dec 29, 2025 – Jan 4, 2026');
  });

  test('niceScale lands on whole-number ticks for counts and fine ticks for shares', () => {
    const counts = { integers: true };
    assert.deepEqual(niceScale(1, 4, counts).ticks, [0, 1]);
    assert.deepEqual(niceScale(382, 4, counts), { max: 400, ticks: [0, 100, 200, 300, 400] });
    assert.deepEqual(niceScale(37568, 4, counts).ticks, [0, 10000, 20000, 30000, 40000]);
    // Shares of plays (the movers axis) must not be forced to whole numbers.
    assert.deepEqual(niceScale(0.076), { max: 0.08, ticks: [0, 0.02, 0.04, 0.06, 0.08] });
    [3, 7, 38, 5963, 268699].forEach((max) => {
      const scale = niceScale(max, 4, counts);
      assert.ok(scale.max >= max);
      assert.ok(scale.ticks.every(Number.isInteger), `integer ticks for ${max}`);
    });
  });

  test('monthPosition maps a date to a fractional month slot', () => {
    assert.equal(dashboard.monthPosition(new Date('2024-06-01T00:00:00Z'), '2024-05'), 1);
    assert.equal(dashboard.monthPosition(new Date('2024-06-30T00:00:00Z'), '2024-05', true), 2);
  });
});

// ── Dashboard integration ────────────────────────────────────────────────────

describe('yearly top tables', () => {
  const bands = (count: number) => Array.from({ length: count }, (_, i) => ({
    name: `Band ${i + 1}`,
    image: null,
    yearsCount: count - i,
    averagePosition: i + 1,
    bestPosition: 1,
    allTimeScrobbles: 1000 - i,
    placements: [{ year: 2024, position: (i % 15) + 1, count: 100 - i }],
  }));
  const mountTable = (count: number, visibleRows?: number) => {
    const container = document.createElement('div');
    document.body.replaceChildren(container);
    yearlyTopBandsTable(container, bands(count), { onSelectArtist: () => {}, onSelectYear: () => {}, visibleRows });
    return container;
  };
  const visibleNames = (container: HTMLElement) => Array
    .from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'))
    .filter((row) => !row.hidden)
    .map((row) => row.querySelector('.lfm-yearly-top__name')?.textContent);

  test('show the first 15 rows and expand or collapse with a toggle', () => {
    const container = mountTable(20);
    const toggle = container.querySelector<HTMLButtonElement>('.lfm-panel__more');
    assert.ok(toggle);
    assert.equal(visibleNames(container).length, 15);
    assert.equal(toggle.textContent, 'Show all 20 bands');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.getAttribute('aria-controls'), 'lfm-yearly-top-bands-table');
    toggle.click();
    assert.equal(visibleNames(container).length, 20);
    assert.equal(toggle.textContent, 'Show first 15');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    toggle.click();
    assert.equal(visibleNames(container).length, 15);
  });

  test('a collapsed table shows the first rows of the current sort order', () => {
    const container = mountTable(20);
    container.querySelector<HTMLButtonElement>('th[data-sort-key="allTime"] button')!.click();
    const names = visibleNames(container);
    assert.equal(names.length, 15);
    assert.equal(names[0], 'Band 1', 'most all-time listens first');
    container.querySelector<HTMLButtonElement>('th[data-sort-key="allTime"] button')!.click();
    assert.deepEqual(visibleNames(container).slice(0, 2), ['Band 20', 'Band 19'], 'ascending surfaces the fewest');
    assert.equal(visibleNames(container).length, 15);
  });

  test('tables at or under the limit have no toggle', () => {
    const container = mountTable(15);
    assert.equal(container.querySelector('.lfm-panel__more'), null);
    assert.equal(visibleNames(container).length, 15);
    const custom = mountTable(3, 2).querySelector('.lfm-panel__more');
    assert.equal(custom?.textContent, 'Show all 3 bands', 'limit is configurable');
  });
});

describe('listening dashboard', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('defaults to last 90 days and renders every panel, timeline, long view, and yearly top-15 tables', async () => {
    await mount();
    assert.equal(window.location.search, '');
    assert.equal($req('.lfm-segment[aria-pressed="true"]').getAttribute('aria-label'), 'Rolling');
    assert.equal($req<HTMLSelectElement>('.lfm-stepper__select').value, 'last-90-days');
    assert.ok(requests.includes('/last-fm-history/reports/rolling_last-90-days.json'));
    assert.ok(requests.includes('/last-fm-history/reports/rolling_last-12-months.json'));
    assert.equal($$('.lfm-kpi').length, 4);
    assert.equal($req('.lfm-kpi__value').textContent, '100');
    assert.equal($('.lfm-area__band') !== null, true, 'the selected 90-day window is shaded on the timeline');
    assert.match($req('[data-lfm="timeline-note"]').textContent || '', /Shaded: last 90 days/);
    assert.equal($$('.lfm-stack').length, 2, 'artist and album focus bars');
    assert.deepEqual($$('.lfm-cols__col').map((col) => col.dataset.key), ['2022', '2023', '2024']);
    assert.equal($$('.lfm-heat__row').length, 4, 'header + one row per year');
    assert.equal($('.lfm-heat__cell[data-month="2022-01"]'), null, 'months before the first scrobble are untracked');
    assert.equal($('.lfm-heat__cell[data-month="2024-07"]'), null, 'months after the data date are untracked');
    assert.ok($req('.lfm-heat__cell[data-month="2023-02"]').classList.contains('is-zero'));
    assert.equal($$('#lfm-yearly-top-bands-table tbody tr').length, 3, 'all bands from yearly top-15 reports render');
    assert.equal($$('#lfm-yearly-top-albums-table tbody tr').length, 2, 'all albums from yearly top-15 reports render');
    assert.equal($$('.is-skeleton').length, 0);
    assert.equal($req('[data-lfm="grid"]').getAttribute('aria-busy'), 'false');
  });

  test('Show top 25 albums toggle expands and collapses immediately without blocking on lookups', async () => {
    await mount();
    const toggle = $req<HTMLButtonElement>('[data-lfm="albums-toggle"]');
    assert.equal(toggle.hidden, false);
    assert.equal(toggle.textContent, 'Show top 25');
    assert.equal($$('.lfm-album').length, 9);

    // Click expands synchronously (even before any promise ticks).
    toggle.click();
    assert.equal($$('.lfm-album').length, 12);
    assert.equal(toggle.textContent, 'Show top 9');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');

    // Click again collapses synchronously.
    toggle.click();
    assert.equal($$('.lfm-album').length, 9);
    assert.equal(toggle.textContent, 'Show top 25');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  });

  test('all time renders lifetime totals, unshaded timeline, and last-12-months movers', async () => {
    await mount('?type=all-time');
    assert.equal(window.location.search, '?type=all-time');
    assert.equal($req('[data-lfm="range"]').textContent, 'Mar 2022 – Jun 2024');
    assert.equal($req('.lfm-kpi__value').textContent, '360');
    assert.equal($req('.lfm-album__title').textContent, 'In Keeping Secrets');
    assert.equal($req('.lfm-bars__name').textContent, 'Coheed and Cambria');
    assert.match($req('[data-lfm="movers-note"]').textContent || '', /Last 12 months vs all time/);
    assert.equal($('.lfm-area__band'), null, 'all time does not shade the 24-month timeline');
    assert.equal($req('[data-lfm="timeline-note"]').textContent, 'Scrobbles per month.');
    assert.equal($req('[data-lfm="artists-note"]').hidden, true);
    assert.equal($('.lfm-bars.has-compare'), null);
    assert.equal($('.lfm-bars__was'), null);
    assert.equal($req('.lfm-bars__row').hasAttribute('aria-label'), false);
  });

  test('selecting a year column loads that year against the one before it', async () => {
    await mount();
    $req('.lfm-cols__col[data-key="2023"]').click();
    await settle();
    assert.equal(window.location.search, '?type=year&period=2023');
    assert.ok(requests.includes('/last-fm-history/reports/year_2023.json'));
    assert.ok(requests.includes('/last-fm-history/reports/year_2022.json'));
    assert.match($req('[data-lfm="range"]').textContent || '', /Jan 1 – Dec 31, 2023 · 365 days · compared with 2022/);
    assert.equal($req('.lfm-cols__col[data-key="2023"]').getAttribute('aria-pressed'), 'true');
    assert.ok($req('.lfm-cols__col[data-key="2024"]').classList.contains('is-muted'));
    assert.equal($$('.lfm-heat__cell.is-selected').length, 12, 'every month of 2023');
    assert.equal($req('.lfm-segment[aria-pressed="true"]').getAttribute('aria-label'), 'Year');
    assert.equal($req<HTMLSelectElement>('.lfm-stepper__select').value, '2023');
  });

  test('a heatmap cell loads its month', async () => {
    await mount();
    $req('.lfm-heat__cell[data-month="2024-05"]').click();
    await settle();
    assert.equal(window.location.search, '?type=month&period=2024-05');
    assert.equal($req('.lfm-kpi__value').textContent, '31');
  });

  test('changing period while a deep link is open keeps the trends slashes readable', async () => {
    await mount('?type=year&period=1999&trends=artists/underoath');
    assert.equal(window.location.search, '?type=year&period=2024&trends=artists/underoath');
  });

  test('?trends=years/YYYY opens the year dialog; closing it clears the parameter', async () => {
    await mount('?trends=years/2023');
    const dialog = $req<HTMLDialogElement>('dialog.lfm-dialog');
    assert.equal(dialog.hasAttribute('open'), true);
    assert.ok(requests.includes('/last-fm-history/trends/years/2023.json'));
    assert.equal($req('.lfm-dialog__title').textContent, '2023');
    assert.equal(dialog.querySelectorAll('.lfm-cols__col').length, 12);
    const firstFact = dialog.querySelector('.lfm-facts dd');
    assert.ok(firstFact);
    assert.equal(firstFact.textContent, '120');
    dialog.close();
    assert.equal(window.location.search, '');
  });

  test('selecting an artist opens its history and records a readable URL', async () => {
    await mount('?type=year&period=2024');
    $req('.lfm-bars__row').click();
    await settle();
    assert.equal(window.location.search, '?type=year&period=2024&trends=artists/underoath');
    assert.ok(requests.includes('/last-fm-history/trends/artists/underoath.json'));
    assert.equal($req('.lfm-dialog__title').textContent, 'Underoath');
    assert.equal($$('.lfm-dialog .lfm-facts dd')[0].textContent, '15');
  });

  test('legacy ?period=<rolling-window> links load that rolling window and shade the timeline', async () => {
    await mount('?period=last-7-days');
    assert.equal(window.location.search, '?type=rolling&period=last-7-days');
    assert.equal($req('.lfm-segment[aria-pressed="true"]').getAttribute('aria-label'), 'Rolling');
    assert.equal($req<HTMLSelectElement>('.lfm-stepper__select').value, 'last-7-days');
    assert.ok(requests.includes('/last-fm-history/reports/rolling_last-7-days.json'));
    assert.ok(requests.includes('/last-fm-history/reports/rolling_last-90-days.json'));
    assert.match($req('[data-lfm="timeline-note"]').textContent || '', /Shaded: last 7 days/);
  });

  test('the last 5 years window is offered, loads its report, and compares against all time', async () => {
    await mount('?type=rolling&period=last-5-years');
    const select = $req<HTMLSelectElement>('.lfm-stepper__select');
    assert.equal(select.value, 'last-5-years');
    assert.equal(select.options[select.options.length - 1].value, 'last-5-years', 'longest window is listed last');
    assert.ok(requests.includes('/last-fm-history/reports/rolling_last-5-years.json'));
    assert.ok(requests.includes('/last-fm-history/reports/all_time.json'));
    assert.equal(
      $req<HTMLButtonElement>('.lfm-stepper__step[aria-label="Previous period"]').disabled,
      true,
      'nothing is longer than five years to step back to',
    );
  });

  test('the timeline stretches to cover the whole 5-year window, then returns to two years', async () => {
    await mount('?type=rolling&period=last-5-years');
    assert.equal($req('#lfm-timeline-title').textContent, 'Since Jun 2019');
    assert.equal($$('[data-lfm="timeline"] tbody tr').length, 61, 'Jun 2019 through Jun 2024');
    assert.ok(requests.includes('/last-fm-history/trends/years/2019.json'));
    assert.ok($('.lfm-area__band'), 'the selection is shaded');
    assert.match($req('[data-lfm="timeline-note"]').textContent || '', /Shaded: last 5 years/);

    const select = $req<HTMLSelectElement>('.lfm-stepper__select');
    select.value = 'last-90-days';
    select.dispatchEvent(new window.Event('change'));
    await settle();
    assert.equal($req('#lfm-timeline-title').textContent, 'The last two years');
    assert.equal($$('[data-lfm="timeline"] tbody tr').length, 24);
  });

  test('yearly top-15 bands table lists all-time listens, sorts in place, and links to artists and years', async () => {
    await mount();
    const table = $req<HTMLTableElement>('#lfm-yearly-top-bands-table');
    const rowNames = (): string[] => $$('#lfm-yearly-top-bands-table tbody tr .lfm-yearly-top__name')
      .map((el) => el.textContent || '');
    const allTimeValues = (): string[] => $$('#lfm-yearly-top-bands-table tbody tr .lfm-yearly-top__alltime')
      .map((el) => el.textContent || '');

    // Default sort: years descending, then average position ascending, then band name.
    assert.deepEqual(rowNames(), ['Coheed and Cambria', 'Paul Simon', 'Underoath']);
    // Coheed comes from all_time.json (120), Paul Simon has no trend file (—), Underoath hydrates from trend (15).
    assert.deepEqual(allTimeValues(), ['120', '—', '15']);
    assert.equal(
      $req('#lfm-yearly-top-bands-table thead th:last-child').textContent,
      'Top 15 years & positions',
    );
    assert.equal(
      $req('#lfm-yearly-top-bands-table thead th[data-sort-key="years"]').getAttribute('aria-sort'),
      'descending',
    );

    // Verify year and position chips for Coheed and Cambria: 2023 #1 (highlighted), 2024 #2.
    const coheedChips = $$('#lfm-yearly-top-bands-table tbody tr:first-child .lfm-yearly-top__chip');
    assert.deepEqual(
      coheedChips.map((chip) => `${chip.dataset.year}:#${chip.dataset.position}`),
      ['2023:#1', '2024:#2'],
    );
    assert.ok(coheedChips[0].classList.contains('is-first'));
    assert.equal(coheedChips[1].classList.contains('is-first'), false);

    // Keep references to existing <tr> nodes to confirm sorting reorders in place.
    const initialRows = new Set($$('#lfm-yearly-top-bands-table tbody tr'));

    // Click All-time header: Coheed (120), Underoath (15), Paul Simon (—).
    $req<HTMLButtonElement>('#lfm-yearly-top-bands-table th[data-sort-key="allTime"] button').click();
    assert.deepEqual(rowNames(), ['Coheed and Cambria', 'Underoath', 'Paul Simon']);
    assert.equal(
      $req('#lfm-yearly-top-bands-table th[data-sort-key="allTime"]').getAttribute('aria-sort'),
      'descending',
    );

    // Click Avg rank header: Underoath (avg #1.0) moves to first.
    $req<HTMLButtonElement>('#lfm-yearly-top-bands-table th[data-sort-key="average"] button').click();
    assert.deepEqual(rowNames(), ['Underoath', 'Coheed and Cambria', 'Paul Simon']);
    assert.equal(
      $req('#lfm-yearly-top-bands-table th[data-sort-key="average"]').getAttribute('aria-sort'),
      'ascending',
    );
    assert.equal($req('#lfm-yearly-top-bands-table th[data-sort-key="years"]').hasAttribute('aria-sort'), false);
    assert.match(
      $req('[data-lfm="yearly-top-bands"] [role="status"]').textContent || '',
      /Sorted by Avg rank, ascending, 3 bands/,
    );
    $$('#lfm-yearly-top-bands-table tbody tr').forEach((row) => assert.ok(initialRows.has(row)));

    // Click Band header twice: ascending then descending.
    const bandBtn = $req<HTMLButtonElement>('#lfm-yearly-top-bands-table th[data-sort-key="name"] button');
    bandBtn.click();
    assert.deepEqual(rowNames(), ['Coheed and Cambria', 'Paul Simon', 'Underoath']);
    bandBtn.click();
    assert.deepEqual(rowNames(), ['Underoath', 'Paul Simon', 'Coheed and Cambria']);
    assert.equal(table.querySelectorAll('thead th[aria-sort]').length, 1);

    // Clicking a year chip loads that year in the dashboard.
    $req<HTMLButtonElement>('#lfm-yearly-top-bands-table .lfm-yearly-top__chip[data-year="2023"]').click();
    await settle();
    assert.equal(window.location.search, '?type=year&period=2023');

    // Clicking a band button opens its trend dialog.
    const underoathButton = $req<HTMLButtonElement>(
      '#lfm-yearly-top-bands-table tbody tr[data-band-key="underoath"] .lfm-yearly-top__artist',
    );
    underoathButton.click();
    await settle();
    assert.equal($req('.lfm-dialog__title').textContent, 'Underoath');
  });

  test('yearly top-15 albums table renders albums, hydrates all-time listens, sorts, and opens dialogs', async () => {
    await mount();
    const rowTitles = (): string[] => $$('#lfm-yearly-top-albums-table tbody tr .lfm-yearly-top__name')
      .map((el) => el.textContent || '');
    const allTimeValues = (): string[] => $$('#lfm-yearly-top-albums-table tbody tr .lfm-yearly-top__alltime')
      .map((el) => el.textContent || '');

    // Graceland (2 yrs: 2022 #1, 2023 #1) ranks before Define the Great Line (1 yr: 2024 #1).
    assert.deepEqual(rowTitles(), ['Graceland', 'Define the Great Line']);
    // Graceland hydrates all-time plays from trends/albums/paul-simon/graceland.json (48).
    assert.deepEqual(allTimeValues(), ['48', '—']);
    assert.equal(
      $req('#lfm-yearly-top-albums-table thead th:last-child').textContent,
      'Top 15 years & positions',
    );

    // Sort by Album ascending flips Define the Great Line first.
    $req<HTMLButtonElement>('#lfm-yearly-top-albums-table th[data-sort-key="name"] button').click();
    assert.deepEqual(rowTitles(), ['Define the Great Line', 'Graceland']);
    assert.match(
      $req('[data-lfm="yearly-top-albums"] [role="status"]').textContent || '',
      /Sorted by Album, ascending, 2 albums/,
    );

    // Clicking Graceland opens its album trend dialog.
    $req<HTMLButtonElement>('#lfm-yearly-top-albums-table tbody tr:last-child .lfm-yearly-top__artist').click();
    await settle();
    assert.equal($req('.lfm-dialog__title').textContent, 'Graceland');
    assert.equal($req('.lfm-dialog__subtitle').textContent, 'Paul Simon');
  });

  test('top lists compare each item with the previous period', async () => {
    await mount('?type=year&period=2024');
    // 2024 is in progress on the data date (June 15), so it reads "so far".
    assert.equal($req('[data-lfm="artists-note"]').textContent, 'Plays in 2024 so far, compared with 2023.');
    assert.equal($req('[data-lfm="albums-note"]').hidden, false);
    assert.deepEqual($$('[data-lfm="artists"] .lfm-key li').map((li) => li.textContent), ['2024 so far', '2023']);
    const [underoath, coheed] = $$('.lfm-bars__row');
    // Underoath isn't in 2023's top list; its monthly history has the real count.
    assert.ok(requests.includes('/last-fm-history/trends/artists/underoath.json'));
    assert.equal(
      underoath.getAttribute('aria-label'),
      '1. Underoath: 50 scrobbles in 2024 so far, compared with 5 in 2023.',
    );
    assert.equal((underoath.querySelector('.lfm-bars__was') as HTMLElement).textContent, 'was 5');
    assert.equal(
      coheed.getAttribute('aria-label'),
      '2. Coheed and Cambria: 30 scrobbles in 2024 so far, compared with 60 in 2023.',
    );
    assert.equal((coheed.querySelector('.lfm-bars__was') as HTMLElement).textContent, 'was 60');
    // The tick shares the bar scale: 60 is the largest value on screen.
    assert.equal((coheed.querySelector('.lfm-bars__then') as HTMLElement).style.getPropertyValue('--value'), '100%');
    assert.equal((coheed.querySelector('.lfm-bars__fill') as HTMLElement).style.getPropertyValue('--value'), '50%');
    // No history file for this album, so it keeps the honest bound: 2023's cutoff.
    assert.equal($req('.lfm-album__count').textContent, '25 plays · was ≤18');
    const expectedAlbumAria = '1. Define the Great Line by Underoath: 25 scrobbles in 2024 so far, '
      + 'compared with at most 18 in 2023 (outside its top 1).';
    assert.equal($req('.lfm-album__button').getAttribute('aria-label'), expectedAlbumAria);
    const topBadges = $$('.lfm-badge').filter((b) => b.closest('[data-lfm="artists"], [data-lfm="albums"]'));
    assert.equal(topBadges.length, 0, 'no "New" badges');

    $req('.lfm-cols__col[data-key="2023"]').click();
    await settle();
    assert.equal(
      $req('[data-lfm="artists-note"]').textContent,
      'Plays in 2023, compared with 2022.',
      'a finished year',
    );
    // Coheed wasn't played in 2022: a real zero, not "New", and no tick at the origin.
    const first = $req('.lfm-bars__row');
    assert.equal((first.querySelector('.lfm-bars__was') as HTMLElement).textContent, 'was 0');
    assert.equal(first.querySelector('.lfm-bars__then'), null);
    assert.equal($req('.lfm-album__count').textContent, '18 plays · was 30');
  });

  test('rolling windows compare with the usual pace', async () => {
    await mount();
    // 90 days against a 365-day baseline: 40 plays there is a usual 10 per 90 days.
    const expectedArtistsNote = 'Plays in the last 90 days. '
      + '“Usual” is your pace over the last 12 months, scaled to 90 days.';
    assert.equal($req('[data-lfm="artists-note"]').textContent, expectedArtistsNote);
    assert.deepEqual(
      $$('[data-lfm="artists"] .lfm-key li').map((li) => li.textContent),
      ['Last 90 days', 'Usual pace (last 12 months)'],
    );
    const expectedRowAria = '1. Underoath: 40 scrobbles in the last 90 days, '
      + 'compared with a usual 10 at your pace over the last 12 months.';
    assert.equal($req('.lfm-bars__row').getAttribute('aria-label'), expectedRowAria);
    assert.equal($req('.lfm-bars__was').textContent, 'usual 10');
    assert.equal($req('.lfm-album__count').textContent, '20 plays · usual 5');
  });

  test('an unknown period in the URL falls back instead of breaking', async () => {
    await mount('?type=year&period=1999');
    assert.equal(window.location.search, '?type=year&period=2024');
    await mount('?period=forever');
    assert.equal(window.location.search, '');
    assert.equal($req('.lfm-segment[aria-pressed="true"]').getAttribute('aria-label'), 'Rolling');
    assert.equal($req<HTMLSelectElement>('.lfm-stepper__select').value, 'last-90-days');
  });
});
