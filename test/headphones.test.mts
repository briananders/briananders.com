import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';

/** Picks an option in one of the filter menus. */
function choose(name: string, value: string): void {
  const select = document.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
  assert.ok(select, `${name} filter exists`);
  select.value = value;
  select.dispatchEvent(new window.Event('change'));
}

/** Lists the filters of the rows still showing. */
function visibleRows(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.row[data-filters]'))
    .filter((row) => row.style.display !== 'none')
    .map((row) => row.dataset.filters || '');
}

describe('headphones filters', () => {
  test('combine, and "All" brings every row back', async (t) => {
    await loadPage(t, { goldenPath: '/headphones/', script: 'headphones/index.ts' });
    assert.equal(visibleRows().length, 12);

    choose('sleeping', 'sleeping');
    assert.equal(visibleRows().length, 3);

    choose('wired-wireless', 'wired');
    assert.deepEqual(visibleRows(), ['wired in-ear sleeping']);

    choose('in-over-ear', 'over-ear');
    assert.deepEqual(visibleRows(), []);

    ['sleeping', 'wired-wireless', 'in-over-ear'].forEach((name) => choose(name, '*'));
    assert.equal(visibleRows().length, 12);
  });
});
