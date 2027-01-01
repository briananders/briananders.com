import type { PageFrontMatter, PageMappingEntry } from '../types.ts';

const BAND_WEBSITES: Record<string, string> = require('../constants/band-websites.ts');
const {
  FAVORITE_ARTIST_ALIASES,
  FAVORITE_ARTIST_RANKS,
}: {
  FAVORITE_ARTIST_ALIASES: Record<string, string>;
  FAVORITE_ARTIST_RANKS: Record<string, number>;
} = require('../constants/favorite-artists.ts');

export interface AdjacentShows {
  previous: PageMappingEntry | null;
  next: PageMappingEntry | null;
}

export interface ShowPriorityArtists {
  names: string[];
  totalCount: number;
  omittedCount: number;
  label: string;
}

export interface ArtistYearCount {
  year: number;
  count: number;
}

export interface ArtistShowStat {
  name: string;
  slug: string;
  count: number;
  years: number[];
  yearCounts: ArtistYearCount[];
  yearsLabel: string;
  showUrls: string[];
  favoriteRank: number | null;
}

export interface MusicHelpers {
  normalizePageUrl: (pageUrl?: string | null) => string;
  formatShowDate: (dateValue?: string | number | Date) => string;
  getPinnedMusicPages: (pageMappingData: PageMappingEntry[]) => PageMappingEntry[];
  getMusicShows: (pageMappingData: PageMappingEntry[]) => PageMappingEntry[];
  getAdjacentShows: (orderedShows: PageMappingEntry[], currentPath: string) => AdjacentShows;
  buildGoogleMapsUrl: (venueQuery?: string | null) => string;
  buildSetlistSearchUrl: (artistName: string, location?: string, year?: string | number) => string;
  buildConcertArchivesSearchUrl: (query?: string | null) => string;
  getBandWebsiteUrl: (bandName?: string | null, explicitUrl?: string | null) => string;
  buildYoutubeWatchUrl: (videoId?: string | null) => string;
  buildYoutubeEmbedUrl: (videoId?: string | null) => string;
  slugifyArtistName: (artistName?: string | null) => string;
  getFavoriteArtistRank: (artistName?: string | null) => number | null;
  getShowPriorityArtists: (showData: PageFrontMatter, maxCount?: number) => ShowPriorityArtists;
  getShowArtistSlugs: (showData: PageFrontMatter) => string[];
  getArtistShowStats: (orderedShows: PageMappingEntry[]) => ArtistShowStat[];
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

/**
 * Normalizes a page URL by stripping any leading or trailing slashes so
 * comparisons stay consistent across templates and tests.
 *
 * @param pageUrl - Relative page URL from `pageMappingData` or template locals.
 * @returns URL without leading or trailing slashes (e.g. `'music/show/2006-06-21-bonner-springs'`).
 */
function normalizePageUrl(pageUrl?: string | null): string {
  if (!pageUrl) {
    return '';
  }
  return String(pageUrl).replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * Converts a front-matter date value into a UTC timestamp in milliseconds for
 * deterministic chronological sorting regardless of host timezone.
 *
 * @param dateValue - Front-matter date value.
 * @returns UTC epoch milliseconds, or `0` if missing or invalid.
 */
function toUtcTimestamp(dateValue?: string | number | Date): number {
  if (dateValue === undefined) {
    return 0;
  }
  const parsed = new Date(dateValue);
  const time = parsed.getTime();
  if (Number.isNaN(time)) {
    return 0;
  }
  return time;
}

/**
 * Formats a show date in UTC as a human-readable string (e.g. `'June 21, 2006'`).
 * Using UTC prevents local timezones from shifting midnight front-matter dates
 * backward by one day and keeps golden builds deterministic.
 *
 * @param dateValue - The show date.
 * @returns Human-readable UTC date string.
 */
function formatShowDate(dateValue?: string | number | Date): string {
  if (dateValue === undefined) {
    return '';
  }
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const monthName = MONTHS[parsed.getUTCMonth()];
  const day = parsed.getUTCDate();
  const year = parsed.getUTCFullYear();
  return `${monthName} ${day}, ${year}`;
}

/**
 * Returns the pinned music section pages (direct children under `music/` such
 * as Last.fm trends, listening history, and music news), ordered by their
 * numeric `musicPinOrder` front-matter field and then alphabetically by title.
 *
 * @param pageMappingData - Full site page index.
 * @returns Pinned music pages in display order.
 */
function getPinnedMusicPages(pageMappingData: PageMappingEntry[]): PageMappingEntry[] {
  const pinnedPages = pageMappingData.filter((page) => {
    const normalized = normalizePageUrl(page.url);
    const segments = normalized.split('/');
    if (segments.length !== 2 || segments[0] !== 'music') {
      return false;
    }
    if (page.data.robots === false || page.data.redirectTo) {
      return false;
    }
    return typeof page.data.musicPinOrder === 'number';
  });

  return pinnedPages.sort((pageA, pageB) => {
    const orderA = pageA.data.musicPinOrder ?? 0;
    const orderB = pageB.data.musicPinOrder ?? 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    const titleA = String(pageA.data.title || '');
    const titleB = String(pageB.data.title || '');
    return titleA.localeCompare(titleB);
  });
}

/**
 * Returns all concert show pages under `music/show/`, sorted chronologically
 * from oldest to newest. Ties on the same date break deterministically by URL.
 *
 * @param pageMappingData - Full site page index.
 * @returns Show pages sorted oldest to newest.
 */
function getMusicShows(pageMappingData: PageMappingEntry[]): PageMappingEntry[] {
  const showPages = pageMappingData.filter((page) => {
    const normalized = normalizePageUrl(page.url);
    const segments = normalized.split('/');
    if (segments.length !== 3 || segments[0] !== 'music' || segments[1] !== 'show') {
      return false;
    }
    if (page.data.robots === false || page.data.redirectTo) {
      return false;
    }
    return true;
  });

  return showPages.sort((showA, showB) => {
    const timeDifference = toUtcTimestamp(showA.data.date) - toUtcTimestamp(showB.data.date);
    if (timeDifference !== 0) {
      return timeDifference;
    }
    return normalizePageUrl(showA.url).localeCompare(normalizePageUrl(showB.url));
  });
}

/**
 * Finds the immediately older (`previous`) and newer (`next`) shows around a
 * given show page URL inside the chronologically ordered show list.
 *
 * @param orderedShows - Shows sorted oldest to newest.
 * @param currentPath - Current show page URL.
 * @returns Adjacent show entries.
 */
function getAdjacentShows(orderedShows: PageMappingEntry[], currentPath: string): AdjacentShows {
  const targetUrl = normalizePageUrl(currentPath);
  const currentIndex = orderedShows.findIndex(
    (entry) => normalizePageUrl(entry.url) === targetUrl
  );

  if (currentIndex === -1) {
    return { previous: null, next: null };
  }

  let previous: PageMappingEntry | null = null;
  let next: PageMappingEntry | null = null;
  if (currentIndex > 0) {
    previous = orderedShows[currentIndex - 1];
  }
  if (currentIndex < orderedShows.length - 1) {
    next = orderedShows[currentIndex + 1];
  }

  return { previous, next };
}

/**
 * Builds a Google Maps search URL for a venue query (address + venue name) so
 * visitors can locate the physical site even if the venue changed names or was
 * demolished.
 *
 * @param venueQuery - Human-readable address or venue search string.
 * @returns Encoded Google Maps search URL.
 */
function buildGoogleMapsUrl(venueQuery?: string | null): string {
  if (!venueQuery) {
    return '';
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venueQuery)}`;
}

/**
 * Builds a targeted Setlist.fm search URL for a band at a specific location and
 * year, used when no direct per-show Setlist.fm page has been confirmed.
 *
 * @param artistName - Band or performer name.
 * @param location - City/venue context for narrowing results.
 * @param year - Four-digit concert year.
 * @returns Encoded Setlist.fm search URL.
 */
function buildSetlistSearchUrl(
  artistName: string,
  location = '',
  year: string | number = '',
): string {
  const parts = [artistName, location, year].filter(Boolean);
  return `https://www.setlist.fm/search?query=${encodeURIComponent(parts.join(' '))}`;
}

/**
 * Builds a Concert Archives search URL for shows that do not yet have a
 * confirmed direct Concert Archives event page.
 *
 * @param query - Concert search query (artist, venue, or tour + year).
 * @returns Encoded Concert Archives search URL.
 */
function buildConcertArchivesSearchUrl(query?: string | null): string {
  if (!query) {
    return 'https://www.concertarchives.org/';
  }
  return `https://www.concertarchives.org/concerts?search=${encodeURIComponent(query)}`;
}

/**
 * Normalizes a band or artist name for lookup against the central band-website
 * dictionary (trimming parenthetical qualifiers such as `(UK)` when needed).
 *
 * @param bandName - Band display name.
 * @returns Lowercased lookup key.
 */
function normalizeBandKey(bandName?: string | null): string {
  if (!bandName) {
    return '';
  }
  return String(bandName)
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
}

/**
 * Resolves a band's verified official website URL, preferring an explicit
 * per-show override and falling back to the centralized `band-websites.ts` map.
 *
 * @param bandName - Band or artist name.
 * @param explicitUrl - Optional per-entry website URL override.
 * @returns Verified external website URL, or empty string when none is known.
 */
function getBandWebsiteUrl(bandName?: string | null, explicitUrl?: string | null): string {
  if (explicitUrl && String(explicitUrl).trim()) {
    return String(explicitUrl).trim();
  }
  const normalized = normalizeBandKey(bandName);
  if (!normalized) {
    return '';
  }
  if (BAND_WEBSITES[normalized]) {
    return BAND_WEBSITES[normalized];
  }
  // Retry without trailing parenthetical qualifier (e.g. "Architects (UK)" -> "architects").
  const stripped = normalized.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (stripped && BAND_WEBSITES[stripped]) {
    return BAND_WEBSITES[stripped];
  }
  return '';
}

/**
 * Builds the canonical YouTube watch URL for a video ID.
 *
 * @param videoId - 11-character YouTube video identifier.
 * @returns Full YouTube watch URL, or empty string if missing.
 */
function buildYoutubeWatchUrl(videoId?: string | null): string {
  if (!videoId) {
    return '';
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(String(videoId).trim())}`;
}

/**
 * Builds the YouTube embed iframe URL for a video ID.
 *
 * @param videoId - 11-character YouTube video identifier.
 * @returns YouTube embed URL with related videos scoped to the same channel.
 */
function buildYoutubeEmbedUrl(videoId?: string | null): string {
  if (!videoId) {
    return '';
  }
  return `https://www.youtube.com/embed/${encodeURIComponent(String(videoId).trim())}?rel=0`;
}

/**
 * Returns a canonical display name for grouping an artist across shows,
 * stripping geographic suffixes like `(UK)` while preserving real band names.
 *
 * @param artistName - Raw band name from show front matter.
 * @returns Canonical display name.
 */
function canonicalArtistName(artistName?: string | null): string {
  if (!artistName) {
    return '';
  }
  const trimmed = String(artistName).trim();
  // Collapse geographic disambiguators like "Architects (UK)" into "Architects".
  return trimmed.replace(/\s*\(UK\)\s*$/i, '').trim();
}

/**
 * Generates a stable, URL-safe slug for an artist name so show filters and
 * `?artist=` query strings match consistently across punctuation variations.
 *
 * @param artistName - Band or artist name.
 * @returns Lowercase hyphenated slug (e.g. `'coheed-and-cambria'`).
 */
function slugifyArtistName(artistName?: string | null): string {
  const canonical = canonicalArtistName(artistName);
  if (!canonical) {
    return '';
  }
  return canonical
    .replace(/\u2019/g, "'")
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Looks up an artist's 1-based priority rank from Brian's Last.fm scrobbles
 * favorites list, or returns `null` when the artist is not ranked.
 *
 * @param artistName - Band or artist name.
 * @returns 1-based favorite rank (lower is higher priority), or `null`.
 */
function getFavoriteArtistRank(artistName?: string | null): number | null {
  const key = normalizeBandKey(canonicalArtistName(artistName));
  if (!key) {
    return null;
  }
  const aliased = FAVORITE_ARTIST_ALIASES[key] || key;
  if (typeof FAVORITE_ARTIST_RANKS[aliased] === 'number') {
    return FAVORITE_ARTIST_RANKS[aliased];
  }
  return null;
}

/**
 * Selects the artist names to display in a show card's title on `/music/`.
 *
 * Shows with `<= maxCount` bands display every artist in original bill order.
 * Large festival bills (`> maxCount` bands) prioritize Brian's favorite artists
 * from the Last.fm scrobbles backend so the card heading stays concise.
 *
 * @param showData - Front-matter data for a single show page.
 * @param maxCount - Maximum number of artist names shown in the link title.
 * @returns Priority artist names, counts, and formatted heading label.
 */
function getShowPriorityArtists(showData: PageFrontMatter, maxCount = 6): ShowPriorityArtists {
  const rawBands = Array.isArray(showData.bands) ? showData.bands : [];
  const bandNames = rawBands
    .map((band) => String(band.name || '').trim())
    .filter(Boolean);

  if (bandNames.length === 0) {
    const fallback = String(showData.bandsSummary || showData.tour || showData.title || '');
    return {
      names: fallback ? [fallback] : [],
      totalCount: fallback ? 1 : 0,
      omittedCount: 0,
      label: fallback,
    };
  }

  if (bandNames.length <= maxCount) {
    return {
      names: bandNames,
      totalCount: bandNames.length,
      omittedCount: 0,
      label: bandNames.join(', '),
    };
  }

  // Rank festival bands by scrobbles-backed favorite rank, breaking ties by bill order.
  const indexed = bandNames.map((name, billIndex) => ({
    name,
    billIndex,
    rank: getFavoriteArtistRank(name),
  }));

  const prioritized = [...indexed].sort((left, right) => {
    const leftRanked = left.rank !== null;
    const rightRanked = right.rank !== null;
    if (leftRanked && rightRanked) {
      return (left.rank as number) - (right.rank as number);
    }
    if (leftRanked !== rightRanked) {
      if (leftRanked) {
        return -1;
      }
      return 1;
    }
    return left.billIndex - right.billIndex;
  });

  const selected = prioritized.slice(0, maxCount).map((entry) => entry.name);
  const omittedCount = bandNames.length - selected.length;
  let label = selected.join(', ');
  if (omittedCount > 0) {
    label = `${label} + ${omittedCount} more`;
  }

  return {
    names: selected,
    totalCount: bandNames.length,
    omittedCount,
    label,
  };
}

/**
 * Returns every canonical artist slug appearing on a show's bill so client-side
 * filtering matches both headline acts and supporting/festival bands.
 *
 * @param showData - Front-matter data for a single show page.
 * @returns Deduplicated array of artist slugs.
 */
function getShowArtistSlugs(showData: PageFrontMatter): string[] {
  const rawBands = Array.isArray(showData.bands) ? showData.bands : [];
  const slugs = new Set<string>();
  rawBands.forEach((band) => {
    const slug = slugifyArtistName(band.name);
    if (slug) {
      slugs.add(slug);
    }
  });
  return Array.from(slugs);
}

/**
 * Formats per-year appearance counts into a compact chronological string
 * (e.g. `'2006, 2007 (×2), 2008, 2009'`).
 *
 * @param yearCounts - Sorted array of `{ year, count }` pairs.
 * @returns Human-readable years summary.
 */
function formatArtistYears(yearCounts: ArtistYearCount[]): string {
  return yearCounts.map((entry) => {
    if (entry.count > 1) {
      return `${entry.year} (\u00d7${entry.count})`;
    }
    return String(entry.year);
  }).join(', ');
}

/**
 * Aggregates every artist across the chronological show archive, computing
 * total appearances, years seen, and matching show URLs.
 *
 * Sorted by times seen descending, then Last.fm favorite rank ascending,
 * then most recent year descending, then alphabetically.
 *
 * @param orderedShows - Chronologically ordered show pages.
 * @returns Aggregated per-artist live appearance stats.
 */
function getArtistShowStats(orderedShows: PageMappingEntry[]): ArtistShowStat[] {
  interface MutableArtistAccumulator {
    name: string;
    slug: string;
    count: number;
    yearMap: Map<number, number>;
    showUrls: string[];
    favoriteRank: number | null;
  }

  const bySlug = new Map<string, MutableArtistAccumulator>();

  orderedShows.forEach((show) => {
    const showYear = new Date(show.data.date || 0).getUTCFullYear();
    const rawBands = Array.isArray(show.data.bands) ? show.data.bands : [];
    const seenOnShow = new Set<string>();

    rawBands.forEach((band) => {
      const displayName = canonicalArtistName(band.name);
      const slug = slugifyArtistName(displayName);
      if (!slug || seenOnShow.has(slug)) {
        return;
      }
      seenOnShow.add(slug);

      let existing = bySlug.get(slug);
      if (!existing) {
        existing = {
          name: displayName,
          slug,
          count: 0,
          yearMap: new Map<number, number>(),
          showUrls: [],
          favoriteRank: getFavoriteArtistRank(displayName),
        };
        bySlug.set(slug, existing);
      }

      existing.count += 1;
      existing.showUrls.push(show.url);
      if (!Number.isNaN(showYear) && showYear > 0) {
        const currentYearCount = existing.yearMap.get(showYear) || 0;
        existing.yearMap.set(showYear, currentYearCount + 1);
      }
    });
  });

  const stats: ArtistShowStat[] = Array.from(bySlug.values()).map((entry) => {
    const sortedYears = Array.from(entry.yearMap.keys()).sort((a, b) => a - b);
    const yearCounts: ArtistYearCount[] = sortedYears.map((year) => ({
      year,
      count: entry.yearMap.get(year) || 1,
    }));
    return {
      name: entry.name,
      slug: entry.slug,
      count: entry.count,
      years: sortedYears,
      yearCounts,
      yearsLabel: formatArtistYears(yearCounts),
      showUrls: entry.showUrls,
      favoriteRank: entry.favoriteRank,
    };
  });

  return stats.sort((left, right) => {
    if (right.count !== left.count) {
      return right.count - left.count;
    }
    let leftFav = Number.POSITIVE_INFINITY;
    if (left.favoriteRank !== null) {
      leftFav = left.favoriteRank;
    }
    let rightFav = Number.POSITIVE_INFINITY;
    if (right.favoriteRank !== null) {
      rightFav = right.favoriteRank;
    }
    if (leftFav !== rightFav) {
      return leftFav - rightFav;
    }
    let leftLatest = 0;
    if (left.years.length > 0) {
      leftLatest = left.years[left.years.length - 1];
    }
    let rightLatest = 0;
    if (right.years.length > 0) {
      rightLatest = right.years[right.years.length - 1];
    }
    if (rightLatest !== leftLatest) {
      return rightLatest - leftLatest;
    }
    return left.name.localeCompare(right.name);
  });
}

// Bind exports to MusicHelpers so TypeScript verifies CJS consumers stay in sync.
const musicHelpers: MusicHelpers = {
  normalizePageUrl,
  formatShowDate,
  getPinnedMusicPages,
  getMusicShows,
  getAdjacentShows,
  buildGoogleMapsUrl,
  buildSetlistSearchUrl,
  buildConcertArchivesSearchUrl,
  getBandWebsiteUrl,
  buildYoutubeWatchUrl,
  buildYoutubeEmbedUrl,
  slugifyArtistName,
  getFavoriteArtistRank,
  getShowPriorityArtists,
  getShowArtistSlugs,
  getArtistShowStats,
};

module.exports = musicHelpers;
