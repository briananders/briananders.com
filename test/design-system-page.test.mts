import { test, describe } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage } from './helpers/browser-page.mts';
import type { BrowserPage } from './helpers/browser-page.mts';

/**
 * Loads the design system page with a clipboard that uses `writeText`.
 */
function loadDesignSystem(
  t: TestContext,
  writeText: (text: string) => Promise<void> = () => Promise.resolve(),
): Promise<BrowserPage> {
  return loadPage(t, {
    goldenPath: '/posts/design-system/',
    script: 'posts/design-system.ts',
    setup: (window) => {
      Object.defineProperty(window.navigator, 'clipboard', { value: { writeText } });
    },
  });
}

/**
 * Returns the messages of the toasts on screen.
 */
function toasts(page: BrowserPage): Array<string | null> {
  return [...page.document.querySelectorAll('.ds-toast')].map((toast) => toast.textContent);
}

/**
 * Asserts that one tab is selected and focused, and only its panel shows.
 */
function assertSelectedTab(page: BrowserPage, id: string): void {
  ['a', 'b', 'c'].forEach((letter) => {
    const tab = page.query(`#tab-${letter}`);
    const active = letter === id;
    assert.equal(tab.getAttribute('aria-selected'), String(active), `tab ${letter}`);
    assert.equal(tab.tabIndex === 0, active, `tab ${letter} is in the tab order only when selected`);
    assert.equal(page.query(`#panel-${letter}`).hidden, !active, `panel ${letter}`);
  });
  assert.equal(page.document.activeElement, page.query(`#tab-${id}`));
}

describe('design system page', () => {
  test('clicking a swatch copies its CSS variable and says so', async (t) => {
    const copied: string[] = [];
    const page = await loadDesignSystem(t, async (text) => {
      copied.push(text);
    });
    page.query('.ds-swatch[data-var="--color-bg"]').click();
    await page.flush();
    assert.deepEqual(copied, ['var(--color-bg)']);
    assert.deepEqual(toasts(page), ['Copied var(--color-bg)']);
  });

  test('says when copying was refused', async (t) => {
    const page = await loadDesignSystem(t, () => Promise.reject(new Error('denied')));
    page.query('.ds-swatch[data-var="--color-bg"]').click();
    await page.flush();
    assert.deepEqual(toasts(page), ['Couldn\'t copy — --color-bg']);
  });

  test('toasts stack, fade and then disappear', async (t) => {
    const page = await loadDesignSystem(t);
    page.document.querySelectorAll<HTMLElement>('[data-toast]').forEach((button) => button.click());
    assert.deepEqual(toasts(page), ['Copied to clipboard.', 'Build succeeded.', 'Something broke.']);
    page.tick(2699);
    assert.equal(page.query('.ds-toast').style.opacity, '');
    page.tick(1);
    assert.equal(page.query('.ds-toast').style.opacity, '0');
    page.tick(400);
    assert.deepEqual(toasts(page), []);
  });

  test('clicking a tab shows its panel', async (t) => {
    const page = await loadDesignSystem(t);
    page.query('#tab-b').click();
    assertSelectedTab(page, 'b');
  });

  test('arrow keys wrap around the tabs, and Home and End jump', async (t) => {
    const page = await loadDesignSystem(t);
    const presses: Array<[string, string, string]> = [
      ['a', 'ArrowLeft', 'c'],
      ['c', 'ArrowRight', 'a'],
      ['a', 'ArrowRight', 'b'],
      ['b', 'End', 'c'],
      ['c', 'Home', 'a']
    ];
    presses.forEach(([from, key, to]) => {
      const event = page.fire(page.query(`#tab-${from}`), 'keydown', { key });
      assert.ok(event.defaultPrevented, `${key} doesn't scroll the page`);
      assertSelectedTab(page, to);
    });
    assert.equal(page.fire(page.query('#tab-a'), 'keydown', { key: 'x' }).defaultPrevented, false);
  });

  test('accordion headers open and close only their own panel', async (t) => {
    const page = await loadDesignSystem(t);
    const trigger = page.query('[aria-controls=acc-2]');
    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(page.query('#acc-2').dataset.open, 'true');
    assert.equal(page.query('#acc-1').dataset.open, 'true', 'the first panel stays open');

    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(page.query('#acc-2').dataset.open, 'false');
  });

  test('the modal opens on its primary button and closes with Escape or a close button', async (t) => {
    const page = await loadDesignSystem(t);
    const modal = page.query('#dsModal');
    page.query('[data-open-modal=dsModal]').click();
    assert.equal(modal.hidden, false);
    assert.equal(page.document.activeElement, page.query('#dsModal .primary'));

    page.fire(page.document, 'keydown', { key: 'a' });
    assert.equal(modal.hidden, false);
    page.fire(page.document, 'keydown', { key: 'Escape' });
    assert.equal(modal.hidden, true);

    page.query('[data-open-modal=dsModal]').click();
    page.query('#dsModal [data-close-modal]').click();
    assert.equal(modal.hidden, true);
  });

  test('the range input drives the progress bar', async (t) => {
    const page = await loadDesignSystem(t);
    page.setValue('#rangeProgressInput', '72');
    assert.equal(page.query('#rangeProgress').style.width, '72%');
  });

  test('works on a page with only some of the components', async (t) => {
    const page = await loadPage(t, {
      body: '<div data-accordion><button class="ds-accordion__trigger"></button></div>',
      script: 'posts/design-system.ts',
    });
    const trigger = page.query('.ds-accordion__trigger');
    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  });
});
