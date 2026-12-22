import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { PageMappingEntry } from '../build/types.ts';
import type { OpenSourceHelpers } from '../build/helpers/open-source.ts';

interface JsonLdNode {
  '@type'?: string;
  itemListElement?: Array<{ name?: string; item?: string }>;
}

const require = createRequire(import.meta.url);
const {
  normalizeOpenSourceUrl,
  getOpenSourceProjects,
  getAdjacentOpenSourceProjects,
}: OpenSourceHelpers = require('../build/helpers/open-source.ts');
const { createSeo, isOpenSourceProject } = require('../build/helpers/seo.ts');

const projectRoot = path.resolve(process.cwd());
const goldenDir = path.join(projectRoot, 'golden');

const EXPECTED_PROJECTS = [
  {
    slug: 'copy-tab-urls',
    title: 'Copy Tab URLs',
    repoUrl: 'https://github.com/briananders/copy-tab-urls',
  },
  {
    slug: 'gif-factory',
    title: 'GIF Factory',
    repoUrl: 'https://github.com/briananders/gif-factory',
  },
  {
    slug: 'glitch-art-factory',
    title: 'Glitch Art Factory',
    repoUrl: 'https://github.com/briananders/glitch-art-factory',
  },
  {
    slug: 'pageweight',
    title: 'Pageweight',
    repoUrl: 'https://github.com/briananders/pageweight',
  },
  {
    slug: 'sublime-text-duplicate',
    title: 'Sublime Duplicate Text',
    repoUrl: 'https://github.com/briananders/sublime-text-dublicate',
  },
  {
    slug: 'two-way-merge',
    title: 'Two Way Merge',
    repoUrl: 'https://github.com/briananders/two-way-merge',
  },
  {
    slug: 'video-optim',
    title: 'VideoOptim',
    repoUrl: 'https://github.com/briananders/VideoOptim',
  }
];

describe('open-source helpers', () => {
  test('normalizeOpenSourceUrl strips leading and trailing slashes safely', () => {
    assert.equal(normalizeOpenSourceUrl('/open-source/pageweight/'), 'open-source/pageweight');
    assert.equal(normalizeOpenSourceUrl('open-source/pageweight'), 'open-source/pageweight');
    assert.equal(normalizeOpenSourceUrl('///open-source///'), 'open-source');
    assert.equal(normalizeOpenSourceUrl(''), '');
    assert.equal(normalizeOpenSourceUrl(null), '');
    assert.equal(normalizeOpenSourceUrl(undefined), '');
  });

  test('getOpenSourceProjects filters non-project and noindex pages and sorts by projectOrder then title', () => {
    const samplePages: PageMappingEntry[] = [
      { url: 'open-source/', data: { title: 'Open Source' } },
      { url: 'posts/something/', data: { title: 'Some Post', projectOrder: 1 } },
      { url: 'open-source/hidden/', data: { title: 'Hidden', robots: false, projectOrder: 1 } },
      { url: 'open-source/redirect/', data: { title: 'Redirect', redirectTo: '/open-source/', projectOrder: 1 } },
      { url: 'open-source/deep/nested/', data: { title: 'Nested', projectOrder: 1 } },
      { url: 'open-source/zeta/', data: { title: 'Zeta' } },
      { url: 'open-source/alpha/', data: { title: 'Alpha' } },
      { url: 'open-source/second/', data: { title: 'Second', projectOrder: 2 } },
      { url: 'open-source/first/', data: { title: 'First', projectOrder: 1 } }
    ];

    const ordered = getOpenSourceProjects(samplePages);
    assert.deepEqual(
      ordered.map((entry) => entry.url),
      ['open-source/first/', 'open-source/second/', 'open-source/alpha/', 'open-source/zeta/'],
    );
  });

  test('getAdjacentOpenSourceProjects resolves previous and next boundaries and unknown paths', () => {
    const ordered: PageMappingEntry[] = [
      { url: 'open-source/a/', data: { title: 'A' } },
      { url: 'open-source/b/', data: { title: 'B' } },
      { url: 'open-source/c/', data: { title: 'C' } }
    ];

    const first = getAdjacentOpenSourceProjects(ordered, 'open-source/a/');
    assert.equal(first.previous, null);
    assert.equal(first.next?.url, 'open-source/b/');

    const middle = getAdjacentOpenSourceProjects(ordered, '/open-source/b');
    assert.equal(middle.previous?.url, 'open-source/a/');
    assert.equal(middle.next?.url, 'open-source/c/');

    const last = getAdjacentOpenSourceProjects(ordered, 'open-source/c/');
    assert.equal(last.previous?.url, 'open-source/b/');
    assert.equal(last.next, null);

    const missing = getAdjacentOpenSourceProjects(ordered, 'open-source/does-not-exist/');
    assert.deepEqual(missing, { previous: null, next: null });
  });
});

describe('open-source SEO metadata', () => {
  const seo = createSeo({ src: path.join(projectRoot, 'src') });
  const baseLocals = {
    name: 'Brian Anders',
    author: 'Brian Anders',
    jobTitle: 'Engineering Manager',
    locale: 'en-US',
    domain: 'https://briananders.com/',
    bandersDrums: { youtube: 'https://www.youtube.com/@bandersdrums' },
  };

  test('isOpenSourceProject distinguishes index from individual project pages', () => {
    assert.equal(isOpenSourceProject('open-source/'), false);
    assert.equal(isOpenSourceProject('open-source/pageweight/'), true);
    assert.equal(isOpenSourceProject('posts/coin-flip/'), false);
  });

  test('types /open-source/ as CollectionPage and emits BreadcrumbList for index and projects', () => {
    const hub = seo({
      ...baseLocals,
      path: 'open-source/',
      title: 'Open Source',
      description: 'Open source tools.',
    });
    assert.equal(hub.schemaType, 'CollectionPage');
    const hubGraph: JsonLdNode[] = JSON.parse(hub.jsonLd)['@graph'];
    const hubBreadcrumbs = hubGraph.find((node) => node['@type'] === 'BreadcrumbList');
    assert.ok(hubBreadcrumbs && hubBreadcrumbs.itemListElement);
    assert.deepEqual(
      hubBreadcrumbs.itemListElement.map((crumb) => crumb.item),
      ['https://briananders.com/', 'https://briananders.com/open-source/'],
    );

    const project = seo({
      ...baseLocals,
      path: 'open-source/video-optim/',
      title: 'VideoOptim',
      description: 'Local video optimizer for macOS.',
    });
    assert.equal(project.schemaType, 'WebPage');
    const projectGraph: JsonLdNode[] = JSON.parse(project.jsonLd)['@graph'];
    const projectBreadcrumbs = projectGraph.find((node) => node['@type'] === 'BreadcrumbList');
    assert.ok(projectBreadcrumbs && projectBreadcrumbs.itemListElement);
    assert.deepEqual(
      projectBreadcrumbs.itemListElement.map((crumb) => crumb.item),
      [
        'https://briananders.com/',
        'https://briananders.com/open-source/',
        'https://briananders.com/open-source/video-optim/'
      ],
    );
  });
});

describe('rendered golden open-source section and about page links', () => {
  // Distribution channels beyond the repository (stores, registries) must be
  // reachable from both the project page and its /about/ tile, so a reader
  // can install the published build without hunting through the README.
  // `onIndexCard` marks listings that are the project's primary package, which
  // the /open-source/ index card surfaces through `packageUrl`.
  const STORE_LISTINGS = [
    {
      slug: 'pageweight',
      url: 'https://chromewebstore.google.com/detail/pageweight/onffgnpmlaphmhjnhcblgcdpdikljdfa',
      onIndexCard: false,
    },
    {
      slug: 'copy-tab-urls',
      url: 'https://chromewebstore.google.com/detail/copy-tab-urls/idlndpmagofdcckjpbichinlfmibfnlj',
      onIndexCard: true,
    }
  ];

  test('project pages and /about/ tiles link to their Chrome Web Store listings', () => {
    const aboutHtml = readFileSync(path.join(goldenDir, 'about', 'index.html'), 'utf8');
    const hubHtml = readFileSync(path.join(goldenDir, 'open-source', 'index.html'), 'utf8');

    for (const listing of STORE_LISTINGS) {
      const pageHtml = readFileSync(path.join(goldenDir, 'open-source', listing.slug, 'index.html'), 'utf8');
      assert.equal(
        pageHtml.includes(listing.url),
        true,
        `/open-source/${listing.slug}/ should link to its Chrome Web Store listing`,
      );
      assert.equal(
        aboutHtml.includes(listing.url),
        true,
        `/about/ ${listing.slug} tile should link to its Chrome Web Store listing`,
      );
      if (listing.onIndexCard) {
        assert.equal(
          hubHtml.includes(listing.url),
          true,
          `/open-source/ ${listing.slug} card should link to its Chrome Web Store listing`,
        );
      }
    }
  });

  test('/open-source/ index lists every repository and appears in site navigation', () => {
    const hubPath = path.join(goldenDir, 'open-source', 'index.html');
    assert.equal(existsSync(hubPath), true, 'golden/open-source/index.html should exist');

    const html = readFileSync(hubPath, 'utf8');
    assert.match(html, /href=\/open-source\/[^>]*>Open Source<\/a>/, 'nav should include Open Source');

    for (const project of EXPECTED_PROJECTS) {
      assert.equal(
        html.includes(`/open-source/${project.slug}/`),
        true,
        `/open-source/ should link to /open-source/${project.slug}/`,
      );
      assert.equal(
        html.includes(project.repoUrl),
        true,
        `/open-source/ should reference exact repo URL ${project.repoUrl}`,
      );
    }
  });

  test('each open-source project page renders its exact repository URL and marketing sections', () => {
    for (const project of EXPECTED_PROJECTS) {
      const pagePath = path.join(goldenDir, 'open-source', project.slug, 'index.html');
      assert.equal(existsSync(pagePath), true, `missing ${pagePath}`);

      const html = readFileSync(pagePath, 'utf8');
      assert.equal(
        html.includes(project.title),
        true,
        `${project.slug} page should include title ${project.title}`,
      );
      assert.equal(
        html.includes(project.repoUrl),
        true,
        `${project.slug} page should include exact repo URL ${project.repoUrl}`,
      );
      assert.equal(
        html.includes('href=/open-source/'),
        true,
        `${project.slug} page should link back to /open-source/`,
      );
      assert.equal(
        html.includes('What it does'),
        true,
        `${project.slug} page should render the features section`,
      );
      assert.equal(
        html.includes('Quick start'),
        true,
        `${project.slug} page should render the quick start section`,
      );
    }
  });

  test('/about/ tiles link to every open-source project page and exact repository URL', () => {
    const aboutPath = path.join(goldenDir, 'about', 'index.html');
    const aboutHtml = readFileSync(aboutPath, 'utf8');

    for (const project of EXPECTED_PROJECTS) {
      assert.equal(
        aboutHtml.includes(`/open-source/${project.slug}/`),
        true,
        `/about/ should link to /open-source/${project.slug}/`,
      );
      assert.equal(
        aboutHtml.includes(project.repoUrl),
        true,
        `/about/ should include exact repo URL ${project.repoUrl}`,
      );
    }
  });
});
