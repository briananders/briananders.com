const documentReady = require('../_modules/document-ready.ts');

export interface MusicFilterController {
  applyFilter: (slug: string, options?: { scrollToShows?: boolean; syncUrl?: boolean }) => void;
  applyArtistSearch: (query: string) => void;
  getActiveSlug: () => string;
}

/**
 * Initializes the interactive artist directory and show-list filter on `/music/`.
 *
 * Keeps the "Artists Seen Live" buttons, the "Filter by artist" select control,
 * the active filter summary banner, and the `?artist=` query parameter synchronized.
 *
 * @param root - Document or container element hosting the music hub markup.
 * @returns Controller methods for testing and programmatic updates, or `null` if markup is absent.
 */
function initMusicHubFilter(root: ParentNode = document): MusicFilterController | null {
  const showList = root.querySelector<HTMLElement>('#music-shows-items');
  const selectEl = root.querySelector<HTMLSelectElement>('#music-artist-select');
  const clearBtn = root.querySelector<HTMLButtonElement>('#music-filter-clear');
  const statusEl = root.querySelector<HTMLElement>('#music-shows-status');
  const activeBanner = root.querySelector<HTMLElement>('#music-active-filter');
  const activeBannerText = root.querySelector<HTMLElement>('#music-active-filter-text');
  const showsSection = root.querySelector<HTMLElement>('#shows-list');
  const searchInput = root.querySelector<HTMLInputElement>('#music-artist-search');
  const singleGroup = root.querySelector<HTMLDetailsElement>('#music-single-artists');
  const searchEmpty = root.querySelector<HTMLElement>('#music-artist-search-empty');

  if (!showList) {
    return null;
  }

  const showItems = Array.from(showList.querySelectorAll<HTMLElement>('.shows-list__item'));
  const artistButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-artist-filter]'));
  const artistListItems = Array.from(root.querySelectorAll<HTMLElement>('.artist-stats-grid__item'));
  const totalShows = Number(statusEl?.dataset.totalShows || showItems.length);
  const dateRange = statusEl?.dataset.dateRange || '';

  const artistMetaBySlug = new Map<string, { label: string; years: string }>();
  artistButtons.forEach((button) => {
    const slug = button.dataset.artistFilter || '';
    const label = button.dataset.artistLabel || button.textContent?.trim() || slug;
    const yearsEl = button.querySelector<HTMLElement>('.artist-stat-card__years');
    let years = '';
    if (yearsEl && yearsEl.textContent) {
      years = yearsEl.textContent.trim();
    }
    if (slug) {
      artistMetaBySlug.set(slug, { label, years });
    }
  });

  let activeSlug = '';

  /**
   * Synchronizes the `?artist=` query parameter in the browser URL without adding history noise.
   *
   * @param slug - Active artist slug, or empty string to clear.
   */
  function syncQueryString(slug: string): void {
    if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') {
      return;
    }
    const url = new URL(window.location.href);
    if (slug) {
      url.searchParams.set('artist', slug);
    } else {
      url.searchParams.delete('artist');
    }
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }

  /**
   * Filters visible show items and updates all linked UI states for the given artist slug.
   *
   * @param nextSlug - Artist slug to filter by, or `''` to show all shows.
   * @param options - Scroll and URL synchronization behavior.
   */
  function applyFilter(
    nextSlug: string,
    options: { scrollToShows?: boolean; syncUrl?: boolean } = {},
  ): void {
    let normalizedSlug = '';
    if (artistMetaBySlug.has(nextSlug)) {
      normalizedSlug = nextSlug;
    }
    activeSlug = normalizedSlug;
    let visibleCount = 0;

    showItems.forEach((item) => {
      const artistsAttr = item.dataset.artists || '';
      const matches = !activeSlug || artistsAttr.includes(`|${activeSlug}|`);
      item.hidden = !matches;
      if (matches) {
        visibleCount += 1;
      }
    });

    artistButtons.forEach((button) => {
      const isSelected = Boolean(activeSlug) && button.dataset.artistFilter === activeSlug;
      button.setAttribute('aria-pressed', String(isSelected));
      button.classList.toggle('is-active', isSelected);
    });

    if (selectEl) {
      selectEl.value = activeSlug;
    }

    if (clearBtn) {
      clearBtn.hidden = !activeSlug;
    }

    let meta: { label: string; years: string } | undefined;
    if (activeSlug) {
      meta = artistMetaBySlug.get(activeSlug);
    }
    if (statusEl) {
      if (activeSlug && meta) {
        let showWord = 'shows';
        if (visibleCount === 1) {
          showWord = 'show';
        }
        statusEl.textContent = `Showing ${visibleCount} of ${totalShows} ${showWord} featuring ${meta.label}`;
      } else {
        let summary = `${totalShows} shows`;
        if (dateRange) {
          summary = `${summary} \u00b7 ${dateRange}`;
        }
        statusEl.textContent = `${summary} \u00b7 Oldest to newest`;
      }
    }

    if (activeBanner && activeBannerText) {
      if (activeSlug && meta) {
        let showWord = 'shows';
        if (visibleCount === 1) {
          showWord = 'show';
        }
        let bannerText = `Filtered by ${meta.label} (${visibleCount} ${showWord}`;
        if (meta.years) {
          bannerText += ` \u00b7 ${meta.years}`;
        }
        bannerText += ').';
        activeBannerText.textContent = bannerText;
        activeBanner.hidden = false;
      } else {
        activeBanner.hidden = true;
      }
    }

    if (options.syncUrl !== false) {
      syncQueryString(activeSlug);
    }

    if (options.scrollToShows && activeSlug && showsSection && typeof showsSection.scrollIntoView === 'function') {
      const prefersReducedMotion = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      let behavior: ScrollBehavior = 'smooth';
      if (prefersReducedMotion) {
        behavior = 'auto';
      }
      showsSection.scrollIntoView({ behavior, block: 'start' });
    }
  }

  /**
   * Filters the visible artist cards in the "Artists Seen Live" directory as the user types.
   *
   * @param query - Raw search string from the artist search input.
   */
  function applyArtistSearch(query: string): void {
    const term = query.trim().toLowerCase();
    let visibleRepeat = 0;
    let visibleSingle = 0;

    artistListItems.forEach((item) => {
      const name = item.dataset.artistName || '';
      const matches = !term || name.includes(term);
      item.hidden = !matches;
      if (matches) {
        const parentGroup = item.closest<HTMLElement>('[data-artist-group]')?.dataset.artistGroup;
        if (parentGroup === 'single') {
          visibleSingle += 1;
        } else {
          visibleRepeat += 1;
        }
      }
    });

    if (singleGroup) {
      if (term && visibleSingle > 0) {
        singleGroup.open = true;
        singleGroup.hidden = false;
      } else if (term && visibleSingle === 0) {
        singleGroup.hidden = true;
      } else {
        singleGroup.hidden = false;
      }
    }

    if (searchEmpty) {
      searchEmpty.hidden = visibleRepeat + visibleSingle > 0;
    }
  }

  artistButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const slug = button.dataset.artistFilter || '';
      if (slug && slug === activeSlug) {
        applyFilter('', { scrollToShows: false });
      } else {
        applyFilter(slug, { scrollToShows: true });
      }
    });
  });

  if (selectEl) {
    selectEl.addEventListener('change', () => {
      applyFilter(selectEl.value, { scrollToShows: false });
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      applyFilter('', { scrollToShows: false });
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      applyArtistSearch(searchInput.value);
    });
  }

  // Apply initial `?artist=` filter if present in the URL.
  if (typeof window !== 'undefined' && window.location && window.location.search) {
    const initialArtist = new URLSearchParams(window.location.search).get('artist') || '';
    if (initialArtist && artistMetaBySlug.has(initialArtist)) {
      applyFilter(initialArtist, { scrollToShows: false, syncUrl: false });
    }
  }

  return {
    applyFilter,
    applyArtistSearch,
    getActiveSlug: () => activeSlug,
  };
}

if (typeof document !== 'undefined') {
  documentReady.document(() => {
    initMusicHubFilter(document);
  });
}

module.exports = {
  initMusicHubFilter,
};
