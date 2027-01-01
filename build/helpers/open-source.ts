import type { PageMappingEntry } from '../types.ts';

export interface AdjacentOpenSourceProjects {
  previous: PageMappingEntry | null;
  next: PageMappingEntry | null;
}

export interface OpenSourceHelpers {
  normalizeOpenSourceUrl: (pageUrl?: string | null) => string;
  getOpenSourceProjects: (pageMappingData: PageMappingEntry[]) => PageMappingEntry[];
  getAdjacentOpenSourceProjects: (
    orderedProjects: PageMappingEntry[],
    currentPath: string,
  ) => AdjacentOpenSourceProjects;
}

/**
 * Strips leading and trailing slashes from a page URL so route matching stays
 * consistent between `pageMappingData` entries and template `locals.path`.
 *
 * @param pageUrl - Relative page URL.
 * @returns Normalized URL path (e.g. `'open-source/pageweight'`).
 */
function normalizeOpenSourceUrl(pageUrl?: string | null): string {
  if (!pageUrl) {
    return '';
  }
  return String(pageUrl).replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * Returns all indexable open source project pages under `/open-source/<slug>/`,
 * ordered by numeric `projectOrder` front matter and then alphabetically by title.
 *
 * @param pageMappingData - Full compiled page index.
 * @returns Ordered array of open source project page entries.
 */
function getOpenSourceProjects(pageMappingData: PageMappingEntry[]): PageMappingEntry[] {
  const projectPages = pageMappingData.filter((page) => {
    const normalized = normalizeOpenSourceUrl(page.url);
    const segments = normalized.split('/');
    if (segments.length !== 2 || segments[0] !== 'open-source') {
      return false;
    }
    if (page.data.robots === false || page.data.redirectTo) {
      return false;
    }
    return true;
  });

  return projectPages.sort((pageA, pageB) => {
    const hasOrderA = typeof pageA.data.projectOrder === 'number';
    const hasOrderB = typeof pageB.data.projectOrder === 'number';
    if (hasOrderA && hasOrderB && pageA.data.projectOrder !== pageB.data.projectOrder) {
      return Number(pageA.data.projectOrder) - Number(pageB.data.projectOrder);
    }
    if (hasOrderA && !hasOrderB) {
      return -1;
    }
    if (!hasOrderA && hasOrderB) {
      return 1;
    }
    const titleA = String(pageA.data.title || '');
    const titleB = String(pageB.data.title || '');
    return titleA.localeCompare(titleB);
  });
}

/**
 * Finds the previous and next open source projects around `currentPath` within
 * the ordered project list so project pages can render sequential navigation.
 *
 * @param orderedProjects - Ordered open source project entries.
 * @param currentPath - Current page path from template locals.
 * @returns Object containing `previous` and `next` project entries or `null`.
 */
function getAdjacentOpenSourceProjects(
  orderedProjects: PageMappingEntry[],
  currentPath: string,
): AdjacentOpenSourceProjects {
  const normalizedCurrent = normalizeOpenSourceUrl(currentPath);
  const currentIndex = orderedProjects.findIndex(
    (project) => normalizeOpenSourceUrl(project.url) === normalizedCurrent,
  );
  if (currentIndex === -1) {
    return { previous: null, next: null };
  }

  let previous: PageMappingEntry | null = null;
  if (currentIndex > 0) {
    previous = orderedProjects[currentIndex - 1];
  }

  let next: PageMappingEntry | null = null;
  if (currentIndex < orderedProjects.length - 1) {
    next = orderedProjects[currentIndex + 1];
  }

  return { previous, next };
}

const openSourceHelpers: OpenSourceHelpers = {
  normalizeOpenSourceUrl,
  getOpenSourceProjects,
  getAdjacentOpenSourceProjects,
};

module.exports = openSourceHelpers;
