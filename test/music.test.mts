import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import type { PageFrontMatter, PageMappingEntry } from '../build/types.ts';
import type { MusicHelpers } from '../build/helpers/music.ts';
import type { MusicFilterController } from '../src/ts/music/index.ts';

const require = createRequire(import.meta.url);
const { globSync }: typeof import('glob') = require('glob');
const matter: typeof import('gray-matter') = require('gray-matter');

const {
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
}: MusicHelpers = require('../build/helpers/music.ts');

const { initMusicHubFilter }: {
  initMusicHubFilter: (root?: ParentNode) => MusicFilterController | null;
} = require('../src/ts/music/index.ts');

const projectRoot = path.resolve(process.cwd());
const showsDir = path.join(projectRoot, 'src/templates/music/show');
const goldenDir = path.join(projectRoot, 'golden');

describe('music helpers', () => {
  test('normalizePageUrl strips leading and trailing slashes', () => {
    assert.equal(
      normalizePageUrl('/music/show/2006-06-19-bonner-springs/'),
      'music/show/2006-06-19-bonner-springs',
    );
    assert.equal(normalizePageUrl('music/'), 'music');
    assert.equal(normalizePageUrl(''), '');
    assert.equal(normalizePageUrl(null), '');
    assert.equal(normalizePageUrl(undefined), '');
  });

  test('formatShowDate formats UTC dates consistently without timezone drift', () => {
    assert.equal(formatShowDate(new Date('2006-06-19T00:00:00.000Z')), 'June 19, 2006');
    assert.equal(formatShowDate('2026-11-14T00:00:00.000Z'), 'November 14, 2026');
    assert.equal(formatShowDate('not-a-date'), '');
    assert.equal(formatShowDate(undefined), '');
  });

  test('getPinnedMusicPages selects direct music children with musicPinOrder sorted ascending', () => {
    const pages: PageMappingEntry[] = [
      { url: 'music/', data: { title: 'Music' } },
      { url: 'music/music-news/', data: { title: 'Music News', musicPinOrder: 3 } },
      { url: 'music/last-fm/', data: { title: 'Recent Listening Trends', musicPinOrder: 1 } },
      { url: 'music/last-fm-scrobbles/', data: { title: 'Music Listening History', musicPinOrder: 2 } },
      { url: 'music/alpha-tie/', data: { title: 'Alpha Tie', musicPinOrder: 2 } },
      { url: 'music/redirected/', data: { title: 'Redirected', musicPinOrder: 1, redirectTo: '/music/' } },
      { url: 'music/show/2006-06-19-bonner-springs/', data: { title: 'Warped Tour', musicPinOrder: 0 } },
      { url: 'music/hidden/', data: { title: 'Hidden', musicPinOrder: 4, robots: false } },
      { url: 'posts/last-fm/', data: { title: 'Old', musicPinOrder: 1 } }
    ];
    const pinned = getPinnedMusicPages(pages);
    assert.deepEqual(
      pinned.map((entry) => entry.url),
      ['music/last-fm/', 'music/alpha-tie/', 'music/last-fm-scrobbles/', 'music/music-news/'],
    );
  });

  test('getMusicShows returns show pages sorted oldest to newest with deterministic URL tiebreaks', () => {
    const pages: PageMappingEntry[] = [
      { url: 'music/show/2024-07-06-inglewood/', data: { date: new Date('2024-07-06T00:00:00.000Z') } },
      { url: 'music/show/2006-06-19-bonner-springs/', data: { date: new Date('2006-06-19T00:00:00.000Z') } },
      { url: 'music/show/2024-07-06-alpha/', data: { date: new Date('2024-07-06T00:00:00.000Z') } },
      { url: 'music/show/redirected/', data: { date: new Date('2005-01-01T00:00:00.000Z'), redirectTo: '/music/' } },
      { url: 'music/last-fm/', data: { date: new Date('2017-09-07T00:00:00.000Z') } },
      { url: 'music/show/hidden/', data: { date: new Date('2010-01-01T00:00:00.000Z'), robots: false } }
    ];
    const shows = getMusicShows(pages);
    assert.deepEqual(
      shows.map((entry) => entry.url),
      [
        'music/show/2006-06-19-bonner-springs/',
        'music/show/2024-07-06-alpha/',
        'music/show/2024-07-06-inglewood/'
      ],
    );
  });

  test('getAdjacentShows handles first, middle, last, and unknown shows', () => {
    const shows: PageMappingEntry[] = [
      { url: 'music/show/a/', data: { title: 'A' } },
      { url: 'music/show/b/', data: { title: 'B' } },
      { url: 'music/show/c/', data: { title: 'C' } }
    ];
    assert.deepEqual(getAdjacentShows(shows, 'music/show/a/'), { previous: null, next: shows[1] });
    assert.deepEqual(getAdjacentShows(shows, 'music/show/b/'), { previous: shows[0], next: shows[2] });
    assert.deepEqual(getAdjacentShows(shows, 'music/show/c/'), { previous: shows[1], next: null });
    assert.deepEqual(getAdjacentShows(shows, 'music/show/missing/'), { previous: null, next: null });
  });

  test('URL builders produce properly encoded external and YouTube links', () => {
    assert.equal(
      buildGoogleMapsUrl('The Beaumont Club, 4050 Pennsylvania Ave, Kansas City, MO'),
      'https://www.google.com/maps/search/?api=1&query='
        + 'The%20Beaumont%20Club%2C%204050%20Pennsylvania%20Ave%2C%20Kansas%20City%2C%20MO',
    );
    assert.equal(buildGoogleMapsUrl(''), '');
    assert.equal(buildGoogleMapsUrl(null), '');
    assert.equal(
      buildSetlistSearchUrl('Nine Inch Nails', 'San Diego, CA', 2026),
      'https://www.setlist.fm/search?query=Nine%20Inch%20Nails%20San%20Diego%2C%20CA%202026',
    );
    assert.equal(
      buildSetlistSearchUrl('Nine Inch Nails'),
      'https://www.setlist.fm/search?query=Nine%20Inch%20Nails',
    );
    assert.equal(
      buildConcertArchivesSearchUrl('Underoath Kansas City 2008'),
      'https://www.concertarchives.org/concerts?search=Underoath%20Kansas%20City%202008',
    );
    assert.equal(buildConcertArchivesSearchUrl(''), 'https://www.concertarchives.org/');
    assert.equal(buildConcertArchivesSearchUrl(null), 'https://www.concertarchives.org/');
    assert.equal(buildYoutubeWatchUrl('1hJV6ZQ2lZo'), 'https://www.youtube.com/watch?v=1hJV6ZQ2lZo');
    assert.equal(buildYoutubeEmbedUrl('1hJV6ZQ2lZo'), 'https://www.youtube.com/embed/1hJV6ZQ2lZo?rel=0');
    assert.equal(buildYoutubeWatchUrl(''), '');
    assert.equal(buildYoutubeEmbedUrl(null), '');
  });

  test('getBandWebsiteUrl resolves canonical names, parenthetical qualifiers, and explicit overrides', () => {
    assert.equal(getBandWebsiteUrl('Underoath'), 'https://underoath777.com/');
    assert.equal(getBandWebsiteUrl('Architects (UK)'), 'https://www.architectsofficial.com/');
    assert.equal(getBandWebsiteUrl('Unknown Band', 'https://example.com/'), 'https://example.com/');
    assert.equal(getBandWebsiteUrl('Unknown Band'), '');
  });

  test('priority artist selection prioritizes Last.fm favorites on large festival bills', () => {
    const smallShow = getShowPriorityArtists({
      bands: [{ name: 'Underoath' }, { name: 'Every Time I Die' }],
    }, 6);
    assert.equal(smallShow.label, 'Underoath, Every Time I Die');
    assert.equal(smallShow.omittedCount, 0);

    const festivalShow = getShowPriorityArtists({
      bands: [
        { name: 'Obscure Opener A' },
        { name: 'Obscure Opener B' },
        { name: 'Underoath' },
        { name: 'Emery' },
        { name: 'Bad Religion' },
        { name: 'Coheed & Cambria' },
        { name: 'The Used' }
      ],
    }, 4);
    assert.deepEqual(festivalShow.names, ['Bad Religion', 'Emery', 'The Used', 'Underoath']);
    assert.equal(festivalShow.omittedCount, 3);
    assert.equal(festivalShow.label, 'Bad Religion, Emery, The Used, Underoath + 3 more');
  });

  test('getArtistShowStats aggregates counts, duplicate years, slugs, and deterministic sorting', () => {
    assert.equal(slugifyArtistName('Architects (UK)'), 'architects');
    assert.equal(slugifyArtistName('Coheed & Cambria'), 'coheed-and-cambria');
    assert.ok(getFavoriteArtistRank('Coheed & Cambria') !== null);

    const shows: PageMappingEntry[] = [
      {
        url: 'music/show/2007-03-06/',
        data: {
          date: new Date('2007-03-06T00:00:00.000Z'),
          bands: [{ name: 'Underoath' }, { name: 'Armor for Sleep' }],
        },
      },
      {
        url: 'music/show/2007-10-15/',
        data: { date: new Date('2007-10-15T00:00:00.000Z'), bands: [{ name: 'Underoath' }] },
      },
      {
        url: 'music/show/2010-11-20/',
        data: { date: new Date('2010-11-20T00:00:00.000Z'), bands: [{ name: 'Architects (UK)' }] },
      },
      {
        url: 'music/show/2011-04-10/',
        data: { date: new Date('2011-04-10T00:00:00.000Z'), bands: [{ name: 'Architects' }] },
      }
    ];

    const stats = getArtistShowStats(shows);
    assert.equal(stats[0].name, 'Underoath');
    assert.equal(stats[0].count, 2);
    assert.equal(stats[0].yearsLabel, '2007 (\u00d72)');
    assert.equal(stats[1].name, 'Architects');
    assert.equal(stats[1].count, 2);
    assert.equal(stats[1].yearsLabel, '2010, 2011');
    assert.deepEqual(getShowArtistSlugs(shows[0].data), ['underoath', 'armor-for-sleep']);
  });
});

describe('music hub interactive artist filter', () => {
  test('filters shows via artist directory buttons, select dropdown, search input, and URL query state', () => {
    const dom = new JSDOM(`<!doctype html><html><body>
      <section id="artists-seen">
        <input id="music-artist-search" type="search" />
        <ul data-artist-group="repeat">
          <li class="artist-stats-grid__item" data-artist-name="underoath">
            <button type="button" data-artist-filter="underoath" data-artist-label="Underoath" aria-pressed="false">
              <span>Underoath</span>
              <span class="artist-stat-card__years">2007, 2008</span>
            </button>
          </li>
        </ul>
        <details id="music-single-artists">
          <summary>Single</summary>
          <ul data-artist-group="single">
            <li class="artist-stats-grid__item" data-artist-name="tophouse">
              <button type="button" data-artist-filter="tophouse" data-artist-label="TopHouse" aria-pressed="false">
                <span>TopHouse</span>
                <span class="artist-stat-card__years">2025</span>
              </button>
            </li>
          </ul>
        </details>
        <p id="music-artist-search-empty" hidden></p>
      </section>
      <section id="shows-list">
        <p id="music-shows-status" data-total-shows="2" data-date-range="2007–2025"></p>
        <select id="music-artist-select">
          <option value="">All</option>
          <option value="underoath">Underoath</option>
          <option value="tophouse">TopHouse</option>
        </select>
        <button id="music-filter-clear" hidden>Clear</button>
        <div id="music-active-filter" hidden><p id="music-active-filter-text"></p></div>
        <ol id="music-shows-items">
          <li class="shows-list__item" data-artists="|underoath|emery|">Show 1</li>
          <li class="shows-list__item" data-artists="|tophouse|">Show 2</li>
        </ol>
      </section>
    </body></html>`, { url: 'https://briananders.com/music/?artist=underoath' });

    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;

    try {
      const controller = initMusicHubFilter(dom.window.document);
      assert.ok(controller, 'controller should initialize');
      assert.equal(controller.getActiveSlug(), 'underoath', 'should honor initial ?artist= query param');

      const items = dom.window.document.querySelectorAll<HTMLElement>('.shows-list__item');
      assert.equal(items[0].hidden, false);
      assert.equal(items[1].hidden, true);
      assert.match(dom.window.document.querySelector('#music-shows-status')?.textContent || '', /1 of 2.*Underoath/);

      // Clear via clear button
      dom.window.document.querySelector<HTMLButtonElement>('#music-filter-clear')?.click();
      assert.equal(controller.getActiveSlug(), '');
      assert.equal(items[0].hidden, false);
      assert.equal(items[1].hidden, false);

      // Search should expand single-show artists when matching one
      controller.applyArtistSearch('toph');
      const singleGroup = dom.window.document.querySelector<HTMLDetailsElement>('#music-single-artists');
      assert.equal(singleGroup?.open, true);
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    }
  });
});

describe('music show templates', () => {
  const showFiles = globSync(`${showsDir}/*.ejs`).sort();

  test(
    'all 47 show templates have complete metadata, setlists, band websites, valid YouTube videos, and no private leaks',
    () => {
      assert.equal(showFiles.length, 47, `expected 47 show templates, found ${showFiles.length}`);

      showFiles.forEach((filePath) => {
        const raw = readFileSync(filePath, 'utf8');
        const relative = path.relative(projectRoot, filePath);
        const { data }: { data: PageFrontMatter } = matter(raw);

        assert.ok(data.tour, `${relative}: missing tour`);
        assert.ok(data.date instanceof Date, `${relative}: date must parse as a YAML Date`);
        assert.ok(data.location, `${relative}: missing location`);
        assert.ok(data.venue && data.venue.name, `${relative}: missing venue.name`);
        assert.ok(data.venue.mapsQuery || data.venue.mapsUrl, `${relative}: missing Google Maps query or URL`);
        assert.ok(Array.isArray(data.tourHistory) && data.tourHistory.length > 0, `${relative}: missing tourHistory`);
        assert.ok(Array.isArray(data.bands) && data.bands.length > 0, `${relative}: missing bands`);

        const bandsWithTracks = data.bands.filter((band) => Array.isArray(band.tracks) && band.tracks.length > 0);
        assert.ok(bandsWithTracks.length > 0, `${relative}: expected at least one band with integrated setlist tracks`);

        data.bands.forEach((band) => {
          const siteUrl = getBandWebsiteUrl(band.name, band.websiteUrl);
          assert.ok(siteUrl, `${relative}: missing verified website URL for band "${band.name}"`);
          if (Array.isArray(band.tracks)) {
            band.tracks.forEach((track) => {
              assert.ok(track.title, `${relative}: track missing title`);
              if (track.video) {
                assert.match(track.video.id, /^[A-Za-z0-9_-]{11}$/, `${relative}: invalid track YouTube id`);
                assert.ok(track.video.title, `${relative}: track video missing title`);
                assert.ok(track.video.description, `${relative}: track video missing description`);
                assert.ok(track.video.channelName, `${relative}: track video missing channelName`);
                assert.match(
                  track.video.channelUrl,
                  /^https:\/\/www\.youtube\.com\//,
                  `${relative}: invalid channelUrl`,
                );
              }
            });
          }
          if (Array.isArray(band.videos)) {
            band.videos.forEach((video) => {
              assert.match(video.id, /^[A-Za-z0-9_-]{11}$/, `${relative}: invalid band YouTube id`);
              assert.ok(video.title, `${relative}: band video missing title`);
              assert.ok(video.description, `${relative}: band video missing description`);
              assert.ok(video.channelName, `${relative}: band video missing channelName`);
              assert.match(video.channelUrl, /^https:\/\/www\.youtube\.com\//, `${relative}: invalid band channelUrl`);
            });
          }
        });

        if (Array.isArray(data.videos)) {
          data.videos.forEach((video) => {
            assert.match(video.id, /^[A-Za-z0-9_-]{11}$/, `${relative}: invalid show YouTube id`);
            assert.ok(video.title, `${relative}: show video missing title`);
            assert.ok(video.description, `${relative}: show video missing description`);
            assert.ok(video.channelName, `${relative}: show video missing channelName`);
            assert.match(video.channelUrl, /^https:\/\/www\.youtube\.com\//, `${relative}: invalid show channelUrl`);
          });
        }

        // Ensure personal Gmail, Drive, Docs, Calendar, Photos, and Vertex redirects never leak into public templates.
        assert.equal(/mail\.google\.com/i.test(raw), false, `${relative}: contains private Gmail link`);
        assert.equal(/drive\.google\.com/i.test(raw), false, `${relative}: contains private Google Drive link`);
        assert.equal(/docs\.google\.com/i.test(raw), false, `${relative}: contains private Google Docs link`);
        assert.equal(/calendar\.google\.com/i.test(raw), false, `${relative}: contains private Google Calendar link`);
        assert.equal(/photos\.google\.com/i.test(raw), false, `${relative}: contains private Google Photos link`);
        assert.equal(
          /vertexaisearch\.cloud\.google\.com/i.test(raw),
          false,
          `${relative}: contains Vertex redirect URL`,
        );
        assert.equal(/iambanders@gmail\.com/i.test(raw), false, `${relative}: contains personal email address`);
      });
    });
});

describe('rendered golden music section', () => {
  /**
   * Reads a rendered HTML page from the golden directory.
   */
  const readGolden = (relativePath: string): string => readFileSync(path.join(goldenDir, relativePath), 'utf8');

  test(
    '/music/ renders Artists Seen Live, interactive artist filter, artist-first show cards, and oldest-to-newest shows',
    () => {
      const html = readGolden('music/index.html');

      const historyPos = html.indexOf('/music/listening-history/');
      const newsPos = html.indexOf('/music/music-news/');
      const artistsSectionPos = html.indexOf('Artists Seen Live');
      const firstShowPos = html.indexOf('/music/show/2006-04-16-west-des-moines/');
      const middleShowPos = html.indexOf('/music/show/2019-05-23-new-orleans/');
      const lastShowPos = html.indexOf('/music/show/2026-11-14-san-francisco/');

      assert.equal(html.includes('/music/last-fm/'), false, 'merged /music/last-fm/ must not be pinned on /music/');
      assert.equal(
        html.includes('/music/last-fm-scrobbles/'),
        false,
        'moved /music/last-fm-scrobbles/ must not be pinned on /music/',
      );
      assert.ok(historyPos > -1 && newsPos > -1, 'both pinned music posts must appear on /music/');
      assert.ok(historyPos < newsPos, 'pinned posts must render in pin order');
      assert.ok(
        artistsSectionPos > newsPos && artistsSectionPos < firstShowPos,
        'Artists Seen Live appears above shows',
      );
      assert.ok(html.includes('music-artist-select'), 'expected synchronized artist select filter');
      assert.ok(html.includes('data-artist-filter=underoath') || html.includes('data-artist-filter="underoath"'));
      assert.ok(firstShowPos < middleShowPos && middleShowPos < lastShowPos, 'shows must be listed oldest to newest');
    },
  );

  test('homepage links to listening history and music news under Music that I have been listening to', () => {
    const homeHtml = readGolden('index.html');
    const sectionStart = homeHtml.indexOf('Music that I have been listening to');
    assert.ok(sectionStart > -1, 'expected homepage music section heading');
    const musicSection = homeHtml.slice(sectionStart);
    assert.ok(musicSection.includes('/music/listening-history/'), 'expected listening history link on homepage');
    assert.ok(musicSection.includes('/music/music-news/'), 'expected music news link on homepage');
  });

  test('/posts/ excludes the moved music posts while legacy and merged URLs redirect cleanly', () => {
    const postsHtml = readGolden('posts/index.html');
    assert.equal(postsHtml.includes('/posts/last-fm/'), false);
    assert.equal(postsHtml.includes('/posts/last-fm-scrobbles/'), false);
    assert.equal(postsHtml.includes('/posts/music-news/'), false);

    const redirectPairs: Array<[string, string]> = [
      ['music/last-fm/index.html', '/music/listening-history/'],
      ['music/last-fm-scrobbles/index.html', '/music/listening-history/'],
      ['posts/last-fm/index.html', '/music/listening-history/'],
      ['posts/last-fm-scrobbles/index.html', '/music/listening-history/'],
      ['posts/music-news/index.html', '/music/music-news/']
    ];
    redirectPairs.forEach(([file, target]) => {
      assert.ok(existsSync(path.join(goldenDir, file)), `missing redirect stub ${file}`);
      const stubHtml = readGolden(file);
      assert.match(stubHtml, /noindex, nofollow/);
      assert.ok(stubHtml.includes(`url=${target}`), `${file} should meta-refresh to ${target}`);
      assert.ok(
        stubHtml.includes(`href=https://briananders.com${target}`)
          || stubHtml.includes(`href="https://briananders.com${target}"`),
        `${file} canonical should point to ${target}`,
      );
    });
  });

  test('redirects.txt maps every historical URL directly to an existing non-redirect golden page', () => {
    const raw = readFileSync(path.join(projectRoot, 'redirects.txt'), 'utf8').trim();
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    assert.ok(lines.length >= 50, `expected historical redirect map, found ${lines.length} entries`);

    const sources = new Set<string>();
    const targets = new Set<string>();
    lines.forEach((line) => {
      const parts = line.trim().split(/\s+/);
      assert.equal(parts.length, 2, `invalid redirect line: ${line}`);
      const [fromUrl, toUrl] = parts;
      assert.ok(fromUrl.startsWith('/') && fromUrl.endsWith('/'), `expected normalized source path: ${fromUrl}`);
      assert.ok(toUrl.startsWith('/') && toUrl.endsWith('/'), `expected normalized target path: ${toUrl}`);
      assert.notEqual(fromUrl, toUrl, `self-redirect not allowed: ${line}`);
      assert.equal(sources.has(fromUrl), false, `duplicate redirect source: ${fromUrl}`);
      sources.add(fromUrl);
      targets.add(toUrl);

      const goldenTarget = path.join(goldenDir, toUrl.replace(/^\/+/, ''), 'index.html');
      assert.ok(existsSync(goldenTarget), `redirect target missing from golden: ${toUrl}`);
      const targetHtml = readFileSync(goldenTarget, 'utf8');
      assert.equal(targetHtml.includes('http-equiv=refresh'), false, `redirect target is itself a redirect: ${toUrl}`);
    });

    targets.forEach((target) => {
      assert.equal(sources.has(target), false, `redirect chain detected through ${target}`);
    });
  });

  test('individual show pages render band sites, setlists, embedded YouTube videos, and clean public copy', () => {
    const html = readGolden('music/show/2007-10-15-kansas-city/index.html');
    assert.match(html, /google\.com\/maps\/search/);
    assert.match(html, /concertarchives\.org\/concerts\/underoath-at-the-beaumont-club-october-15-2007/);
    assert.match(html, /underoath777\.com/);
    assert.match(html, /Tour &amp; Band History/);
    assert.match(html, /Lineup &amp; Setlists/);
    assert.match(html, /youtube\.com\/embed\//);
    assert.match(html, /Watch video on YouTube/);
    assert.equal(html.includes('lazyImage()'), false, 'developer placeholder instructions must not appear publicly');
    assert.match(html, /\/music\/show\/2007-07-28-lamoni\//);
    assert.match(html, /\/music\/show\/2008-02-19-kansas-city\//);
  });

  test('band-level YouTube videos render immediately after each band setlist and curated festival bills match', () => {
    const aftershockHtml = readGolden('music/show/2022-10-09-sacramento/index.html');
    const aftershockDom = new JSDOM(aftershockHtml);
    const aftershockBandItems = Array.from(
      aftershockDom.window.document.querySelectorAll('.band-setlist-item'),
    );
    assert.equal(aftershockBandItems.length, 4, 'Aftershock 2022 should list the 4 curated bands');

    aftershockBandItems.forEach((item) => {
      const tracksEl = item.querySelector('.band-setlist-tracks');
      const videosEl = item.querySelector('.band-setlist-videos');
      assert.ok(tracksEl, 'each Aftershock band item should include its setlist tracks');
      assert.ok(videosEl, 'each Aftershock band item should include embedded videos right after its setlist');
      assert.ok(
        tracksEl.compareDocumentPosition(videosEl) & aftershockDom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        'band videos should appear immediately after the band tracks inside the same band item',
      );
    });
    assert.equal(
      aftershockDom.window.document.querySelector('.show-videos'),
      null,
      'Aftershock 2022 should not render a separate bottom show-videos section',
    );

    const festivalCounts: Array<[string, number]> = [
      ['music/show/2006-06-19-bonner-springs/index.html', 16],
      ['music/show/2009-08-04-bonner-springs/index.html', 12],
      ['music/show/2024-10-20-las-vegas/index.html', 22]
    ];
    festivalCounts.forEach(([goldenPath, expectedCount]) => {
      const dom = new JSDOM(readGolden(goldenPath));
      const bandItems = dom.window.document.querySelectorAll('.band-setlist-item');
      assert.equal(bandItems.length, expectedCount, `${goldenPath} should list ${expectedCount} curated bands`);
    });
  });

  test('music hub show list items avoid paint-clipping containment that truncates hovered cards', () => {
    const css = readGolden('styles/music/index.css');
    const itemRules = css.match(/\.shows-list__item\{[^}]*\}/g) || [];
    assert.ok(itemRules.length > 0, 'expected compiled .shows-list__item rule in golden/styles/music/index.css');
    itemRules.forEach((rule) => {
      assert.equal(
        /content-visibility\s*:\s*auto/i.test(rule),
        false,
        `unexpected content-visibility:auto on .shows-list__item clips hovered card lift: ${rule}`,
      );
      assert.equal(
        /contain\s*:[^;}]*paint/i.test(rule),
        false,
        `unexpected paint containment on .shows-list__item clips hovered card lift: ${rule}`,
      );
      assert.equal(
        /overflow(?:-[xy])?\s*:\s*(?:hidden|clip)/i.test(rule),
        false,
        `unexpected overflow clipping on .shows-list__item clips hovered card lift: ${rule}`,
      );
    });
  });
});
