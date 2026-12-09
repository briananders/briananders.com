// -----------------------------------------------------------------------------
// Last.fm listening dashboard controller.
//
// Drives the unified music listening dashboard (/music/listening-history/):
//   - Defaults to the rolling last-90-days window.
//   - Offers every published period (all time, rolling, year, quarter, month,
//     week), a 24-month context timeline (stretched back to cover longer
//     selections such as the last 5 years) with the active span shaded, year
//     columns, a year × month heatmap, and sortable yearly top-15 bands and albums tables.
//
// Every panel re-renders against the same selected period so the numbers
// always agree. URL state: ?type=&period= for the period, ?trends= for the
// drill-down dialog (keeping legacy ?period=last-7-days links working too).
// -----------------------------------------------------------------------------

import type {
  ColumnDatum,
  HeatmapRow,
  KpiDirection,
  KpiTile,
  ListComparison,
  YearlyTopTableHandle
} from './charts.ts';
import type {
  ComparisonEntry,
  LastFmAlbum,
  LastFmArtist,
  LastFmReport,
  LastUpdatedInfo,
  PeriodSpan,
  PeriodTypeKey,
  PeriodTypeOption,
  ReportIndex,
  ReportIndexEntry,
  RollingWindow,
  TrendDescriptor,
  TrendItemInput,
  TrendPayload,
  YearTotalRow,
  YearTotalsPayload
} from './data.ts';
import type {
  MonthlySeriesRow,
  MoverRow,
  ReportSummary,
  YearlyReportInput,
  YearlyTopAlbum,
  YearlyTopBand
} from './stats.ts';

const charts = require('./charts.ts');
const createDetailDialog = require('./detail-dialog.ts');
const data = require('./data.ts');
const { h, replace } = require('./dom.ts');
const format = require('./format.ts');
const stats = require('./stats.ts');

interface PeriodOption {
  slug: string;
  label: string;
  short?: string;
}

interface ResolvedListComparison extends ListComparison {
  months: { from: string; to: string } | null;
}

interface CompareListsResult {
  note: string;
  artists: ResolvedListComparison;
  albums: ResolvedListComparison;
}

interface DashboardState {
  type: PeriodTypeKey;
  slug: string;
  index: ReportIndex | null;
  asOf: Date;
  token: number;
  limits: { albums: number; artists: number };
  report: LastFmReport | null;
  span: PeriodSpan | null;
  compare: CompareListsResult | null;
  yearTotals: YearTotalRow[] | null;
  heatRows: HeatmapRow[] | null;
  timelineSeries: MonthlySeriesRow[] | null;
  /** "start/end" months of `timelineSeries`, and of the series being fetched. */
  timelineKey: string | null;
  timelinePending: string | null;
  yearlyTopBands: YearlyTopBand[] | null;
  yearlyTopAlbums: YearlyTopAlbum[] | null;
}

const DEFAULT_TYPE: PeriodTypeKey = 'rolling';
const DEFAULT_PERIOD = 'last-90-days';
const { YEARLY_TOP_LIMIT }: { YEARLY_TOP_LIMIT: number } = stats;
const TREND_FETCH_CONCURRENCY = 8;
const LIMITS = { albums: [9, 25], artists: [10, 25] } as const;
const TIMELINE_MONTHS = 24;

/**
 * Runs an async worker across `items` with bounded concurrency so large batches
 * of trend requests do not saturate browser connection pools.
 *
 * @param {T[]} items - Items to process.
 * @param {number} concurrency - Maximum simultaneous workers.
 * @param {(item: T) => Promise<void>} worker - Async worker callback.
 * @returns {Promise<void>} Resolves once every item has finished.
 */
async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (!items.length) return;
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = items[nextIndex];
      nextIndex += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * Extracts a lifetime play count from a trend payload, falling back to summing
 * its monthly counts when `totalScrobbles` is omitted.
 *
 * @param {TrendPayload} trend - Parsed trend JSON.
 * @returns {number} Lifetime play count.
 */
function totalFromTrend(trend: TrendPayload): number {
  if (typeof trend.totalScrobbles === 'number' && !Number.isNaN(trend.totalScrobbles)) {
    return trend.totalScrobbles;
  }
  return (trend.months || []).reduce((sum, row) => sum + (Number(row.count) || 0), 0);
}

/**
 * Upper-cases the first character.
 *
 * @param {string} text - Input.
 * @returns {string} Capitalised text.
 */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Month index of a date relative to a "YYYY-MM" origin, with the day as a
 * fraction so a 7-day window shades a sliver rather than a whole month.
 *
 * @param {Date} date - UTC date.
 * @param {string} origin - First month of the series.
 * @param {boolean} [endOfDay=false] - Measure to the end of the day.
 * @returns {number} Fractional month index.
 */
function monthPosition(date: Date, origin: string, endOfDay: boolean = false): number {
  const [oy, om] = origin.split('-').map(Number);
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const day = date.getUTCDate() - (endOfDay ? 0 : 1);
  return (y * 12 + m) - (oy * 12 + (om - 1)) + day / daysInMonth;
}

/**
 * Months the context timeline covers: the last 24 by default, reaching back
 * to the start of the selected period when that period overlaps the default
 * window but begins earlier (a 5-year rolling window, or a year that straddles
 * the window's start), so the whole selection is shaded. Periods that end
 * before the window stay unshaded rather than stretching it across years.
 *
 * @param {Date} asOf - Data freshness date (last month shown).
 * @param {{start: Date, end: Date} | null} span - Selected period's span (null for all time).
 * @returns {{start: string, end: string}} First and last "YYYY-MM" months.
 */
function timelineRange(asOf: Date, span: { start: Date; end: Date } | null): { start: string; end: string } {
  const end = stats.monthKey(asOf);
  const defaultStart = stats.monthKey(asOf, -(TIMELINE_MONTHS - 1));
  if (!span) return { start: defaultStart, end };
  const spanStart = stats.monthKey(span.start);
  const overlaps = stats.monthKey(span.end) >= defaultStart;
  return { start: overlaps && spanStart < defaultStart ? spanStart : defaultStart, end };
}

/**
 * Writes a URL to history with the slashes in `?trends=artists/…` left
 * readable (URLSearchParams encodes them as %2F; they're legal in a query).
 *
 * @param {URL} url - Target URL.
 * @param {'push'|'replace'} how - History method.
 * @param {unknown} historyState - State object to store.
 */
function writeUrl(url: URL, how: 'push' | 'replace', historyState: unknown): void {
  url.search = url.search.replace(/%2F/gi, '/');
  if (how === 'push') {
    window.history.pushState(historyState, '', url);
  } else {
    window.history.replaceState(historyState, '', url);
  }
}

/**
 * Re-renders a container, then puts focus back on the element that had it
 * (matched by data-key / data-month) so clicking a chart mark to change the
 * period doesn't throw keyboard users back to the top of the page.
 *
 * @param {HTMLElement} container - Region being re-rendered.
 * @param {() => void} render - Render callback.
 */
function preserveFocus(container: HTMLElement, render: () => void): void {
  const active = document.activeElement as HTMLElement | null;
  const key = active && container.contains(active) && (active.dataset?.key || active.dataset?.month);
  render();
  if (!key) return;
  const next = container.querySelector<HTMLElement>(`[data-key="${key}"], [data-month="${key}"]`);
  if (next) {
    next.tabIndex = 0;
    next.focus({ preventScroll: true });
  }
}

/**
 * Boots a dashboard root element.
 *
 * @param {HTMLElement} root - Element with `data-lfm-dashboard`.
 */
function initDashboard(root: HTMLElement): void {
  const $ = (name: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-lfm="${name}"]`);
  const els = {
    grid: $('grid')!,
    periods: $('periods')!,
    stepper: $('stepper'),
    range: $('range')!,
    kpis: $('kpis')!,
    albums: $('albums')!,
    albumsNote: $('albums-note')!,
    albumsToggle: $('albums-toggle')!,
    artists: $('artists')!,
    artistsNote: $('artists-note')!,
    artistsToggle: $('artists-toggle')!,
    focus: $('focus')!,
    focusNote: $('focus-note')!,
    movers: $('movers')!,
    moversNote: $('movers-note')!,
    timeline: $('timeline'),
    timelineTitle: $('timeline-title'),
    timelineNote: $('timeline-note'),
    years: $('years'),
    heatmap: $('heatmap'),
    yearlyTopBands: $('yearly-top-bands'),
    yearlyTopBandsNote: $('yearly-top-bands-note'),
    yearlyTopAlbums: $('yearly-top-albums'),
    yearlyTopAlbumsNote: $('yearly-top-albums-note'),
  };

  const state: DashboardState = {
    type: DEFAULT_TYPE,
    slug: DEFAULT_PERIOD,
    index: null,
    asOf: new Date(),
    token: 0,
    limits: { albums: LIMITS.albums[0], artists: LIMITS.artists[0] },
    report: null,
    span: null,
    compare: null,
    yearTotals: null,
    heatRows: null,
    timelineSeries: null,
    timelineKey: null,
    timelinePending: null,
    yearlyTopBands: null,
    yearlyTopAlbums: null,
  };

  // -- Drill-down dialog + ?trends= URL sync ----------------------------------

  const dialog = createDetailDialog({
    asOf: () => state.asOf,
    onClose: () => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('trends')) return;
      if (window.history.state && window.history.state.lfmTrend) {
        window.history.back();
      } else {
        url.searchParams.delete('trends');
        writeUrl(url, 'replace', window.history.state);
      }
    },
  });

  /**
   * Opens the dialog for an artist, album, or year and records it in the URL.
   *
   * @param {TrendItemInput} item - Trend descriptor (kind + names/year).
   */
  const openTrend = (item: TrendItemInput): void => {
    const path: string = data.trendPath(item);
    const url = new URL(window.location.href);
    url.searchParams.set('trends', path);
    writeUrl(url, 'push', { lfmTrend: path });
    dialog.open({ ...item, path });
  };

  const syncDialogToUrl = (): void => {
    const trend: TrendDescriptor | null = data.parseTrendPath(
      new URLSearchParams(window.location.search).get('trends')
    );
    if (!trend) {
      dialog.close();
      return;
    }
    if (!dialog.isOpenFor(trend.path)) dialog.open(trend);
  };
  window.addEventListener('popstate', syncDialogToUrl);

  // -- Period model -------------------------------------------------------------

  const filenameFor = (type: PeriodTypeKey, slug: string): string => (
    type === 'all-time' ? 'all_time.json' : `${type}_${slug}.json`
  );

  const periodsOf = (type: PeriodTypeKey): PeriodOption[] => {
    if (type === 'rolling') {
      return (data.ROLLING_WINDOWS as readonly RollingWindow[]).map((w) => ({
        slug: w.key, label: w.label, short: w.short,
      }));
    }
    return (data.reportsOfType(state.index, type) as ReportIndexEntry[]).map((entry) => ({
      slug: data.periodSlug(entry.filename, type),
      label: entry.label,
    }));
  };

  const labelFor = (type: PeriodTypeKey, slug: string): string => {
    if (type === 'all-time') return 'All time';
    const match = periodsOf(type).find((p) => p.slug === slug);
    return match ? match.label : slug;
  };

  let allTimeSpanPromise: Promise<PeriodSpan | null> | null = null;
  /**
   * All-time reports carry no dates; derive the span from the first month
   * with scrobbles in the earliest year's trend file.
   *
   * @returns {Promise<PeriodSpan | null>} Span.
   */
  const allTimeSpan = (): Promise<PeriodSpan | null> => {
    if (!allTimeSpanPromise) {
      allTimeSpanPromise = (data.getYearTotals() as Promise<YearTotalsPayload>)
        .then((totals) => (
          data.getTrend(`years/${Math.min(...totals.years.map((y) => y.year))}`) as Promise<TrendPayload>
        ))
        .then((trend) => {
          const first = (stats.fillMonths(trend.months) as MonthlySeriesRow[]).find((row) => row.value > 0);
          if (!first) return null;
          const [y, m] = first.month.split('-').map(Number);
          const start = new Date(Date.UTC(y, m - 1, 1));
          const end = state.asOf;
          return { start, end, days: Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000)) };
        })
        .catch(() => null);
    }
    return allTimeSpanPromise;
  };

  const spanFor = (report: LastFmReport, type: PeriodTypeKey): Promise<PeriodSpan | null> => (type === 'all-time'
    ? allTimeSpan()
    : Promise.resolve(data.periodSpan(report, type, state.asOf)));

  // -- URL <-> period ---------------------------------------------------------

  const writePeriodToUrl = (): void => {
    const url = new URL(window.location.href);
    const trends = url.searchParams.get('trends');
    url.searchParams.delete('type');
    url.searchParams.delete('period');
    url.searchParams.delete('trends');
    if (state.type === DEFAULT_TYPE && state.slug === DEFAULT_PERIOD) {
      // Default selection keeps the URL clean.
    } else if (state.type === 'all-time') {
      url.searchParams.set('type', 'all-time');
    } else {
      url.searchParams.set('type', state.type);
      url.searchParams.set('period', state.slug);
    }
    if (trends) {
      url.searchParams.set('trends', trends);
    }
    writeUrl(url, 'replace', window.history.state);
  };

  /**
   * Resolves the requested period against what the data actually offers,
   * defaulting to the last 90 days rolling window when unspecified and
   * preserving legacy `?period=<rolling-window>` links without a `type`.
   *
   * @param {string|null} type - Requested type.
   * @param {string|null} slug - Requested slug.
   * @returns {{type: PeriodTypeKey, slug: string}} Valid period.
   */
  const resolvePeriod = (type: string | null, slug: string | null): { type: PeriodTypeKey; slug: string } => {
    if (!type) {
      const isRollingSlug = slug !== null
        && (data.ROLLING_WINDOWS as readonly RollingWindow[]).some((w) => w.key === slug);
      if (isRollingSlug && slug) {
        return { type: 'rolling', slug };
      }
      return { type: DEFAULT_TYPE, slug: DEFAULT_PERIOD };
    }
    const matchedType = (data.PERIOD_TYPES as readonly PeriodTypeOption[]).find((t) => t.key === type);
    if (!matchedType) {
      return { type: DEFAULT_TYPE, slug: DEFAULT_PERIOD };
    }
    if (matchedType.key === 'all-time') {
      return { type: 'all-time', slug: 'all-time' };
    }
    const validType = matchedType.key;
    const options = periodsOf(validType);
    if (!options.length) {
      return { type: DEFAULT_TYPE, slug: DEFAULT_PERIOD };
    }
    if (slug !== null && options.some((p) => p.slug === slug)) {
      return { type: validType, slug };
    }
    if (validType === 'rolling' && options.some((p) => p.slug === DEFAULT_PERIOD)) {
      return { type: 'rolling', slug: DEFAULT_PERIOD };
    }
    return { type: validType, slug: options[0].slug };
  };

  // -- Toolbar ------------------------------------------------------------------

  const renderToolbar = (): void => {
    const segments = (data.PERIOD_TYPES as readonly PeriodTypeOption[]).map((t) => ({
      key: t.key, long: t.label, short: t.label, pressed: state.type === t.key, label: t.label,
    }));
    replace(els.periods, segments.map((seg) => h('button', {
      type: 'button',
      class: 'lfm-segment',
      'aria-pressed': String(seg.pressed),
      'aria-label': seg.label,
      onclick: () => {
        if (seg.key !== state.type) selectPeriod(seg.key, null);
      },
    }, [
      h('span', { class: 'lfm-segment__long', text: seg.long }),
      h('span', { class: 'lfm-segment__short', text: seg.short })
    ])));

    if (!els.stepper) return;
    els.stepper.hidden = state.type === 'all-time';
    if (state.type === 'all-time') return;
    const options = periodsOf(state.type);
    const at = options.findIndex((p) => p.slug === state.slug);
    const select = h('select', {
      class: 'lfm-stepper__select',
      id: 'lfm-period',
      'aria-label': `${capitalize(state.type)} to show`,
      onchange: (event: Event) => {
        const target = event.target as HTMLSelectElement;
        selectPeriod(state.type, target.value);
      },
    }, options.map((p) => h('option', { value: p.slug, selected: p.slug === state.slug, text: p.label })));
    replace(els.stepper, [
      h('button', {
        type: 'button',
        class: 'button lfm-stepper__step',
        'aria-label': 'Previous period',
        disabled: at >= options.length - 1,
        onclick: () => selectPeriod(state.type, options[at + 1].slug),
      }, '‹'),
      select,
      h('button', {
        type: 'button',
        class: 'button lfm-stepper__step',
        'aria-label': 'Next period',
        disabled: at <= 0,
        onclick: () => selectPeriod(state.type, options[at - 1].slug),
      }, '›')
    ]);
  };

  // -- Panels -------------------------------------------------------------------

  const renderKpis = (
    report: LastFmReport,
    span: PeriodSpan | null,
    comparison: LastFmReport | null,
    compSpan: PeriodSpan | null,
    comp: ComparisonEntry | null
  ): void => {
    const now: ReportSummary = stats.summarize(report, span);
    const before: ReportSummary | null = comparison ? stats.summarize(comparison, compSpan) : null;
    const vs = comp ? `vs ${comp.label}` : '';
    const direction = (value: number): KpiDirection => {
      if (Math.abs(value) < 0.005) return 'flat';
      return value > 0 ? 'up' : 'down';
    };
    const tiles: KpiTile[] = [
      {
        label: 'Scrobbles',
        value: format.number(now.total),
        sub: span ? `over ${format.number(span.days)} days` : null,
      },
      {
        label: 'Per day',
        value: now.perDay === null ? '—' : format.number(now.perDay),
        delta: before && before.perDay && now.perDay !== null ? {
          dir: direction(now.perDay / before.perDay - 1),
          text: format.signedPercent(now.perDay / before.perDay - 1),
          note: vs,
        } : null,
        sub: before ? null : 'average scrobbles',
      },
      {
        label: 'Top 10 artists',
        value: format.percent(now.top10Share),
        delta: before ? {
          dir: direction(now.top10Share - before.top10Share),
          text: format.signedPoints(now.top10Share - before.top10Share),
          note: vs,
        } : null,
        sub: before ? null : 'share of all plays',
      }
    ];
    if (comparison) {
      tiles.push({
        label: 'New albums',
        value: String(stats.newAlbums(report, comparison)),
        sub: `of the top ${(report.albums || []).length} are new ${vs}`,
      });
    } else {
      tiles.push({
        label: 'Years tracked',
        value: span ? (span.days / 365.25).toFixed(1) : '—',
        sub: span ? `since ${format.monthLabel(stats.monthKey(span.start), true)}` : null,
      });
    }
    charts.kpiTiles(els.kpis, tiles);
  };

  /**
   * Item-level comparison for the top lists. Calendar periods show each item's
   * count in the previous period. Rolling windows have no earlier window of the
   * same length, so they show the comparison window's count scaled to this
   * window's days: the "usual" pace the KPI tiles already compare against.
   *
   * An item outside the comparison's top list starts as unknown (shown as
   * "≤ cutoff"); for months, quarters and years `resolveMissing` replaces that
   * with the real count from monthly history.
   *
   * @param {LastFmReport} report - Selected report.
   * @param {LastFmReport|null} comparison - Comparison report.
   * @param {ComparisonEntry|null} comp - Comparison descriptor.
   * @param {PeriodSpan|null} span - Selected span.
   * @param {PeriodSpan|null} compSpan - Comparison span.
   * @returns {CompareListsResult|null} Note plus per-list options; null for all time.
   */
  const compareLists = (
    report: LastFmReport,
    comparison: LastFmReport | null,
    comp: ComparisonEntry | null,
    span: PeriodSpan | null,
    compSpan: PeriodSpan | null
  ): CompareListsResult | null => {
    if (!comparison || !comp) return null;
    const pace = state.type === 'rolling';
    if (pace && !(span && compSpan)) return null;
    const label = labelFor(state.type, state.slug);
    const nowLabel = span && span.partial ? `${label} so far` : label;
    const during = pace ? `in the ${nowLabel.toLowerCase()}` : `in ${nowLabel}`;
    const over = comp.type === 'all-time' ? 'all time' : `the ${comp.label}`;
    const scale = pace && span && compSpan ? span.days / compSpan.days : 1;
    // Calendar months line up with the monthly trend files; weeks don't.
    const months = ['month', 'quarter', 'year'].includes(state.type) && compSpan
      ? { from: stats.monthKey(compSpan.start), to: stats.monthKey(compSpan.end) }
      : null;
    let note = `Plays ${during}, compared with ${comp.label}.`;
    if (pace && span) {
      note = `Plays ${during}. “Usual” is your pace over ${over}, scaled to ${format.number(span.days)} days.`;
    }
    const forList = (list: 'artists' | 'albums'): ResolvedListComparison => {
      const atMost = Math.round(stats.cutoff(comparison, list) * scale);
      const outside = `outside its top ${(comparison[list] || []).length}`;
      return {
        values: stats.compareCounts(report, comparison, list, scale),
        atMost,
        months,
        word: pace ? 'usual' : 'was',
        nowLabel,
        beforeLabel: pace ? `Usual pace (${comp.label})` : comp.label,
        describe: (name: string, count: number, before: number | null): string => {
          const head = `${name}: ${format.number(count)} scrobbles ${during}`;
          if (pace) {
            return before === null
              ? `${head}, compared with a usual of at most ${format.number(atMost)}`
                + ` at your pace over ${over} (${outside}).`
              : `${head}, compared with a usual ${format.number(before)} at your pace over ${over}.`;
          }
          return before === null
            ? `${head}, compared with at most ${format.number(atMost)} in ${comp.label} (${outside}).`
            : `${head}, compared with ${format.number(before)} in ${comp.label}.`;
        },
      };
    };
    return { note, artists: forList('artists'), albums: forList('albums') };
  };

  /**
   * Looks up the real comparison count for on-screen items that fell outside
   * the comparison's top list. Only months, quarters and years line up with
   * the monthly trend files; anything else keeps its "≤ cutoff" bound, as does
   * any item whose trend file can't be loaded.
   *
   * @param {'artists'|'albums'} list - Which top list.
   * @param {number} limit - Items on screen.
   * @returns {Promise<void>} Settles once every lookup has.
   */
  const resolveMissing = (list: 'artists' | 'albums', limit: number): Promise<void> => {
    const compare = state.compare && state.compare[list];
    if (!compare || !compare.months || !state.report) return Promise.resolve();
    const { from, to } = compare.months;
    const lookups = list === 'albums'
      ? (state.report.albums || []).slice(0, limit).map((item, i) => {
        if (compare.values[i] !== null) return null;
        const path: string = data.trendPath({ kind: 'album', artist: item.artist, album: item.album });
        return (data.getTrend(path) as Promise<TrendPayload>)
          .then((trend) => { compare.values[i] = stats.sumMonths(trend.months, from, to); })
          .catch(() => {});
      })
      : (state.report.artists || []).slice(0, limit).map((item, i) => {
        if (compare.values[i] !== null) return null;
        const path: string = data.trendPath({ kind: 'artist', artist: item.name });
        return (data.getTrend(path) as Promise<TrendPayload>)
          .then((trend) => { compare.values[i] = stats.sumMonths(trend.months, from, to); })
          .catch(() => {});
      });
    return Promise.all(lookups).then(() => {});
  };

  const renderAlbums = (report: LastFmReport): void => {
    charts.albumGrid(els.albums, report.albums || [], {
      limit: state.limits.albums,
      compare: state.compare && state.compare.albums,
      onSelect: (album: LastFmAlbum) => openTrend({
        kind: 'album', artist: album.artist, album: album.album, image: album.albumImage,
      }),
    });
    const [few, many] = LIMITS.albums;
    els.albumsToggle.hidden = (report.albums || []).length <= few;
    els.albumsToggle.textContent = state.limits.albums === few ? `Show top ${many}` : `Show top ${few}`;
    els.albumsToggle.setAttribute('aria-expanded', String(state.limits.albums !== few));
  };

  const renderArtists = (report: LastFmReport): void => {
    charts.artistBars(els.artists, report.artists || [], {
      limit: state.limits.artists,
      compare: state.compare && state.compare.artists,
      onSelect: (artist: LastFmArtist) => openTrend({ kind: 'artist', artist: artist.name, image: artist.image }),
    });
    const [few, many] = LIMITS.artists;
    els.artistsToggle.hidden = (report.artists || []).length <= few;
    els.artistsToggle.textContent = state.limits.artists === few ? `Show top ${many}` : `Show top ${few}`;
    els.artistsToggle.setAttribute('aria-expanded', String(state.limits.artists !== few));
  };

  /**
   * Movers compare the period with its comparison. All time has nothing
   * earlier, so it flips the question: the last 12 months against the
   * lifetime baseline.
   *
   * @param {LastFmReport} report - Selected report.
   * @param {LastFmReport|null} comparison - Comparison report.
   * @param {ComparisonEntry|null} comp - Comparison descriptor.
   * @param {LastFmReport|null} recent - Last-12-months report (all time only).
   */
  const renderMovers = (
    report: LastFmReport,
    comparison: LastFmReport | null,
    comp: ComparisonEntry | null,
    recent: LastFmReport | null
  ): void => {
    let now = report;
    let before = comparison;
    let nowLabel = labelFor(state.type, state.slug);
    let vsLabel = comp ? comp.label : '';
    if (!comparison && recent) {
      now = recent;
      before = report;
      nowLabel = 'Last 12 months';
      vsLabel = 'all time';
    }
    if (!before) {
      els.moversNote.textContent = '';
      replace(els.movers, h('p', { class: 'lfm-status', text: 'Nothing to compare this period with.' }));
      return;
    }
    const rows: MoverRow[] = stats.movers(now, before, 8);
    els.moversNote.textContent = `Change in share of plays: ${nowLabel} vs ${vsLabel}.`;
    if (!rows.length) {
      replace(els.movers, h('p', { class: 'lfm-status', text: 'No change worth charting.' }));
      return;
    }
    charts.dumbbell(els.movers, rows, { nowLabel, beforeLabel: capitalize(vsLabel) });
  };

  /**
   * Period picks from the long-view charts happen at the bottom of the page;
   * bring the toolbar back into view so the reader sees what loaded.
   *
   * @param {PeriodTypeKey} type - Report type.
   * @param {string} slug - Period slug.
   */
  const selectFromChart = (type: PeriodTypeKey, slug: string): void => {
    selectPeriod(type, slug);
    const toolbar = root.querySelector('.lfm-toolbar');
    if (toolbar && toolbar.getBoundingClientRect().top < 0) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      toolbar.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  };

  const renderYears = (span: PeriodSpan | null): void => {
    if (!els.years || !state.yearTotals) return;
    const yearsEl = els.years;
    const first = span ? span.start.getUTCFullYear() : null;
    const last = span ? span.end.getUTCFullYear() : null;
    const currentYear = state.asOf.getUTCFullYear();
    const rows: ColumnDatum[] = state.yearTotals.map((row) => ({
      key: String(row.year),
      label: String(row.year),
      short: `’${String(row.year).slice(2)}`,
      value: row.total,
      note: row.year === currentYear ? 'Year to date' : null,
    }));
    preserveFocus(yearsEl, () => {
      charts.columns(yearsEl, rows, {
        isEmphasized: state.type === 'all-time' || first === null || last === null
          ? null
          : (d: ColumnDatum) => Number(d.key) >= first && Number(d.key) <= last,
        onSelect: (d: ColumnDatum) => selectFromChart('year', d.key),
        labelHeader: 'Year',
      });
      yearsEl.querySelectorAll<HTMLElement>('.lfm-cols__col').forEach((col, i) => { col.dataset.key = rows[i].key; });
    });
    yearsEl.classList.remove('is-skeleton');
  };

  const renderHeatmap = (span: PeriodSpan | null): void => {
    if (!els.heatmap || !state.heatRows) return;
    const heatmapEl = els.heatmap;
    const { heatRows } = state;
    const from: string | null = span && state.type !== 'all-time' ? stats.monthKey(span.start) : null;
    const to: string | null = span && state.type !== 'all-time' ? stats.monthKey(span.end) : null;
    const monthExists = new Set(periodsOf('month').map((p) => p.slug));
    preserveFocus(heatmapEl, () => {
      charts.heatmap(heatmapEl, heatRows, {
        isSelected: (key: string) => Boolean(from && to && key >= from && key <= to),
        onSelect: (key: string) => { if (monthExists.has(key)) selectFromChart('month', key); },
        onSelectYear: (year: number) => selectFromChart('year', String(year)),
      });
    });
    heatmapEl.classList.remove('is-skeleton');
  };

  // The markup's heading describes the default 24-month window.
  const defaultTimelineTitle = els.timelineTitle ? els.timelineTitle.textContent : null;

  const renderTimeline = (span: PeriodSpan | null): void => {
    if (!els.timeline) return;
    const range = timelineRange(state.asOf, state.type === 'all-time' ? null : span);
    const key = `${range.start}/${range.end}`;
    if (state.timelineKey !== key) {
      // Keep the current chart up until the months for the new range arrive.
      if (state.timelinePending !== key) loadTimeline(range).catch(() => {});
      return;
    }
    if (!state.timelineSeries) return;
    const series = state.timelineSeries;
    if (els.timelineTitle) {
      els.timelineTitle.textContent = series.length > TIMELINE_MONTHS
        ? `Since ${format.monthLabel(range.start)}`
        : defaultTimelineTitle;
    }
    const origin = series[0].month;
    let band: { from: number; to: number } | null = null;
    let bandLabel: string | undefined;
    if (span && state.type !== 'all-time') {
      const from = monthPosition(span.start, origin);
      const to = monthPosition(span.end, origin, true);
      if (to > 0 && from < series.length) {
        band = { from, to };
        bandLabel = labelFor(state.type, state.slug);
      }
    }
    if (els.timelineNote) {
      if (band && bandLabel) {
        els.timelineNote.textContent = `Scrobbles per month. Shaded: ${bandLabel.toLowerCase()}.`;
      } else {
        els.timelineNote.textContent = 'Scrobbles per month.';
      }
    }
    charts.areaChart(els.timeline, series, { band, bandLabel });
    els.timeline.classList.remove('is-skeleton');
  };

  const renderYearlyTopBands = (
    bands: YearlyTopBand[],
    yearCount: number,
    yearRange: string
  ): YearlyTopTableHandle | null => {
    if (!els.yearlyTopBands) return null;
    if (els.yearlyTopBandsNote) {
      let rangeSuffix = '';
      if (yearRange) {
        rangeSuffix = ` (${yearRange})`;
      }
      els.yearlyTopBandsNote.textContent = `${format.number(bands.length)} bands across ${format.number(yearCount)} `
        + `years${rangeSuffix}. Default order: years in the top ${YEARLY_TOP_LIMIT}, then average position. `
        + 'Select a band for its history or a year chip to load that year.';
    }
    const handle: YearlyTopTableHandle = charts.yearlyTopBandsTable(els.yearlyTopBands, bands, {
      topLimit: YEARLY_TOP_LIMIT,
      onSelectArtist: (band: YearlyTopBand) => openTrend({
        kind: 'artist',
        artist: band.name,
        image: band.image,
      }),
      onSelectYear: (year: number) => selectFromChart('year', String(year)),
    });
    els.yearlyTopBands.classList.remove('is-skeleton');
    return handle;
  };

  const renderYearlyTopAlbums = (
    albums: YearlyTopAlbum[],
    yearCount: number,
    yearRange: string
  ): YearlyTopTableHandle | null => {
    if (!els.yearlyTopAlbums) return null;
    if (els.yearlyTopAlbumsNote) {
      let rangeSuffix = '';
      if (yearRange) {
        rangeSuffix = ` (${yearRange})`;
      }
      els.yearlyTopAlbumsNote.textContent = `${format.number(albums.length)} albums across `
        + `${format.number(yearCount)} years${rangeSuffix}. Default order: years in the top ${YEARLY_TOP_LIMIT}, `
        + 'then average position. Select an album for its history or a year chip to load that year.';
    }
    const handle: YearlyTopTableHandle = charts.yearlyTopAlbumsTable(els.yearlyTopAlbums, albums, {
      topLimit: YEARLY_TOP_LIMIT,
      onSelectAlbum: (album: YearlyTopAlbum) => openTrend({
        kind: 'album',
        artist: album.artist,
        album: album.album,
        image: album.image,
      }),
      onSelectYear: (year: number) => selectFromChart('year', String(year)),
    });
    els.yearlyTopAlbums.classList.remove('is-skeleton');
    return handle;
  };

  const renderRange = (span: PeriodSpan | null, comp: ComparisonEntry | null): void => {
    const parts: string[] = [];
    if (state.type === 'all-time') {
      if (span) {
        parts.push(`${format.monthLabel(stats.monthKey(span.start))} – `
          + `${format.monthLabel(stats.monthKey(span.end))}`);
      }
    } else if (span) {
      parts.push(format.dateRange(span));
      parts.push(`${format.number(span.days)} days`);
    }
    if (comp) parts.push(`compared with ${comp.label}`);
    els.range.textContent = parts.join(' · ');
  };

  /**
   * Loads a period (plus its comparison) and re-renders every panel.
   *
   * @param {string|null} type - Report type.
   * @param {string|null} slug - Period slug (null = default/newest of that type).
   */
  const selectPeriod = async (type: string | null, slug: string | null): Promise<void> => {
    ({ type: state.type, slug: state.slug } = resolvePeriod(type, slug));
    const request = ++state.token;
    writePeriodToUrl();
    renderToolbar();
    const comp: ComparisonEntry | null = data.comparisonFor(state.index, state.type, state.slug);
    els.grid.classList.add('is-refreshing');
    els.grid.setAttribute('aria-busy', 'true');
    try {
      const [report, comparison, recent] = await Promise.all([
        data.getReport(filenameFor(state.type, state.slug)) as Promise<LastFmReport>,
        comp ? (data.getReport(comp.filename) as Promise<LastFmReport>).catch(() => null) : null,
        state.type === 'all-time'
          ? (data.getReport('rolling_last-12-months.json') as Promise<LastFmReport>).catch(() => null)
          : null
      ]);
      const [span, compSpan] = await Promise.all([
        spanFor(report, state.type),
        comparison && comp ? spanFor(comparison, comp.type) : null
      ]);
      if (request !== state.token) return;
      state.report = report;
      state.span = span;
      state.compare = compareLists(report, comparison, comp, span, compSpan);
      [els.albumsNote, els.artistsNote].forEach((note) => {
        note.textContent = state.compare ? state.compare.note : '';
        note.hidden = !state.compare;
      });
      renderRange(span, comparison ? comp : null);
      renderKpis(report, span, comparison, compSpan, comparison ? comp : null);
      els.focusNote.textContent = `Share of ${format.number(report.totalScrobbles)} scrobbles, by chart position.`;
      charts.focusBars(els.focus, [
        { label: 'Artists', bands: stats.focusBands(report, 'artists') },
        { label: 'Albums', bands: stats.focusBands(report, 'albums') }
      ]);
      renderMovers(report, comparison, comparison ? comp : null, recent);
      renderYears(span);
      renderHeatmap(span);
      renderTimeline(span);
      // The top lists wait for any history lookups so their numbers don't change after paint.
      await Promise.all([
        resolveMissing('albums', state.limits.albums),
        resolveMissing('artists', state.limits.artists)
      ]);
      if (request !== state.token) return;
      renderAlbums(report);
      renderArtists(report);
      [els.kpis, els.albums, els.artists, els.focus, els.movers].forEach((el) => el.classList.remove('is-skeleton'));
    } catch {
      if (request !== state.token) return;
      els.range.textContent = 'That period couldn’t be loaded. Try another one.';
    } finally {
      if (request === state.token) {
        els.grid.classList.remove('is-refreshing');
        els.grid.setAttribute('aria-busy', 'false');
      }
    }
  };

  // -- Long-view data (loaded once) -------------------------------------------------

  const loadHistoryPanels = async (): Promise<void> => {
    const totals: YearTotalsPayload = await data.getYearTotals();
    const yearTotals = totals.years.slice().sort((a, b) => a.year - b.year);
    state.yearTotals = yearTotals;
    renderYears(state.span);
    const lastMonth: string = stats.monthKey(state.asOf);
    const trends: TrendPayload[] = await Promise.all(
      yearTotals.map((row) => (data.getTrend(`years/${row.year}`) as Promise<TrendPayload>)
        .catch(() => ({ months: [] })))
    );
    const series: MonthlySeriesRow[][] = trends.map((trend, i) => stats.fillMonths(
      trend.months,
      `${yearTotals[i].year}-01`,
      `${yearTotals[i].year}-12`
    ));
    // Months before the first scrobble and after the data's freshness date are
    // "not tracked" (null), which is different from a tracked month of zero.
    const firstRow = series.flat().find((m) => m.value > 0);
    const first = firstRow ? firstRow.month : '0000-00';
    state.heatRows = yearTotals.map((row, i) => ({
      year: row.year,
      months: series[i].map((m) => (m.month < first || m.month > lastMonth ? null : m.value)),
    })).reverse();
    renderHeatmap(state.span);
  };

  const loadTimeline = async ({ start, end }: { start: string; end: string }): Promise<void> => {
    const key = `${start}/${end}`;
    state.timelinePending = key;
    const years: number[] = [];
    for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) years.push(y);
    const trends: TrendPayload[] = await Promise.all(
      years.map((y) => (data.getTrend(`years/${y}`) as Promise<TrendPayload>).catch(() => ({ months: [] })))
    );
    // A newer period may have asked for a different range while this one loaded.
    if (state.timelinePending !== key) return;
    state.timelinePending = null;
    state.timelineSeries = stats.fillMonths(trends.flatMap((t) => t.months || []), start, end);
    state.timelineKey = key;
    renderTimeline(state.span);
  };

  /**
   * Loads every calendar-year report alongside the all-time report to build
   * both yearly top-15 tables, then hydrates all-time play totals for items
   * outside the all-time top 50 from their monthly trend files.
   *
   * @returns {Promise<void>} Resolves once initial tables render and hydration finishes.
   */
  const loadYearlyTopLists = async (): Promise<void> => {
    if (!els.yearlyTopBands && !els.yearlyTopAlbums) return;
    const yearEntries = data.reportsOfType(state.index, 'year') as ReportIndexEntry[];
    const [allTimeReport, loadedYears] = await Promise.all([
      (data.getReport('all_time.json') as Promise<LastFmReport>).catch(() => null),
      Promise.all(
        yearEntries.map(async (entry): Promise<YearlyReportInput | null> => {
          const yearNumber = Number(data.periodSlug(entry.filename, 'year'));
          if (!Number.isInteger(yearNumber)) return null;
          try {
            const yearReport = await (data.getReport(entry.filename) as Promise<LastFmReport>);
            return { year: yearNumber, report: yearReport };
          } catch {
            return null;
          }
        })
      )
    ]);
    const validReports = loadedYears.filter((entry): entry is YearlyReportInput => entry !== null);
    const sortedYears = validReports.map((entry) => entry.year).sort((a, b) => a - b);
    let yearRange = '';
    if (sortedYears.length === 1) {
      yearRange = String(sortedYears[0]);
    } else if (sortedYears.length > 1) {
      yearRange = `${sortedYears[0]}–${sortedYears[sortedYears.length - 1]}`;
    }

    const bands: YearlyTopBand[] = stats.yearlyTopBands(validReports, YEARLY_TOP_LIMIT, allTimeReport);
    const albums: YearlyTopAlbum[] = stats.yearlyTopAlbums(validReports, YEARLY_TOP_LIMIT, allTimeReport);
    state.yearlyTopBands = bands;
    state.yearlyTopAlbums = albums;

    const bandsHandle = renderYearlyTopBands(bands, sortedYears.length, yearRange);
    const albumsHandle = renderYearlyTopAlbums(albums, sortedYears.length, yearRange);

    const missingBands = bands.filter((band) => band.allTimeScrobbles === null);
    const missingAlbums = albums.filter((album) => album.allTimeScrobbles === null);

    await Promise.all([
      bandsHandle ? runWithConcurrency(missingBands, TREND_FETCH_CONCURRENCY, async (band) => {
        const key = band.name.toLowerCase();
        const path: string = data.trendPath({ kind: 'artist', artist: band.name });
        try {
          const trend = await (data.getTrend(path) as Promise<TrendPayload>);
          bandsHandle.setAllTimeScrobbles(key, totalFromTrend(trend));
        } catch {
          bandsHandle.setAllTimeScrobbles(key, null);
        }
      }).then(() => bandsHandle.refreshSortIfActive('allTime')) : Promise.resolve(),
      albumsHandle ? runWithConcurrency(missingAlbums, TREND_FETCH_CONCURRENCY, async (album) => {
        const key = `${album.artist.toLowerCase()}\u0000${album.album.toLowerCase()}`;
        const path: string = data.trendPath({ kind: 'album', artist: album.artist, album: album.album });
        try {
          const trend = await (data.getTrend(path) as Promise<TrendPayload>);
          albumsHandle.setAllTimeScrobbles(key, totalFromTrend(trend));
        } catch {
          albumsHandle.setAllTimeScrobbles(key, null);
        }
      }).then(() => albumsHandle.refreshSortIfActive('allTime')) : Promise.resolve()
    ]);
  };

  // -- Boot ---------------------------------------------------------------------

  // Expand/collapse immediately so the button responds without waiting on
  // comparison trend lookups; hydrate any missing counts afterward.
  els.albumsToggle.addEventListener('click', () => {
    const [few, many] = LIMITS.albums;
    if (state.limits.albums === few) {
      state.limits.albums = many;
    } else {
      state.limits.albums = few;
    }
    if (!state.report) return;
    const activeToken = state.token;
    const targetReport = state.report;
    renderAlbums(targetReport);
    resolveMissing('albums', state.limits.albums).then(() => {
      if (state.token === activeToken && state.report === targetReport) {
        renderAlbums(targetReport);
      }
    });
  });
  els.artistsToggle.addEventListener('click', () => {
    const [few, many] = LIMITS.artists;
    if (state.limits.artists === few) {
      state.limits.artists = many;
    } else {
      state.limits.artists = few;
    }
    if (!state.report) return;
    const activeToken = state.token;
    const targetReport = state.report;
    renderArtists(targetReport);
    resolveMissing('artists', state.limits.artists).then(() => {
      if (state.token === activeToken && state.report === targetReport) {
        renderArtists(targetReport);
      }
    });
  });

  const boot = async (): Promise<void> => {
    const lastUpdated = await (data.getLastUpdated() as Promise<LastUpdatedInfo>).catch(() => null);
    if (lastUpdated && lastUpdated.datetime) state.asOf = new Date(lastUpdated.datetime);
    state.index = await (data.getIndex() as Promise<ReportIndex>).catch(() => null);
    const params = new URLSearchParams(window.location.search);
    selectPeriod(params.get('type'), params.get('period'));
    loadHistoryPanels().catch(() => {});
    renderTimeline(state.span);
    loadYearlyTopLists().catch(() => {
      if (els.yearlyTopBands) {
        els.yearlyTopBands.classList.remove('is-skeleton');
        replace(
          els.yearlyTopBands,
          h('p', { class: 'lfm-status is-error', text: `Yearly top-${YEARLY_TOP_LIMIT} bands could not be loaded.` })
        );
      }
      if (els.yearlyTopAlbums) {
        els.yearlyTopAlbums.classList.remove('is-skeleton');
        replace(
          els.yearlyTopAlbums,
          h('p', { class: 'lfm-status is-error', text: `Yearly top-${YEARLY_TOP_LIMIT} albums could not be loaded.` })
        );
      }
    });
    syncDialogToUrl();
  };
  renderToolbar();
  boot();
}

module.exports = {
  init(): void {
    document.querySelectorAll<HTMLElement>('[data-lfm-dashboard]').forEach(initDashboard);
  },
  monthPosition,
  timelineRange,
};
