import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);

interface GridDebugModule {
  init: () => void;
}

describe('grid-debug overlay', () => {
  /**
   * Sets up a clean JSDOM instance and requires a fresh grid-debug module instance.
   */
  function setupTestEnvironment(url = 'http://localhost/'): GridDebugModule {
    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body></body></html>', { url });
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      KeyboardEvent: dom.window.KeyboardEvent,
      URLSearchParams: dom.window.URLSearchParams,
    });

    // Clear module cache so grid-debug module state is reset
    const resolvedPath = require.resolve('../src/ts/_modules/grid-debug.ts');
    delete require.cache[resolvedPath];

    return require('../src/ts/_modules/grid-debug.ts');
  }

  test('activates overlay automatically when grid query param is present', () => {
    const gridDebug = setupTestEnvironment('http://localhost/?grid');
    gridDebug.init();

    const overlay = document.getElementById('grid-debug-overlay');
    assert.ok(overlay, 'overlay element should exist in DOM');
    assert.equal(overlay.dataset.active, 'true');
  });

  test('does not activate overlay when grid query param is false', () => {
    const gridDebug = setupTestEnvironment('http://localhost/?grid=false');
    gridDebug.init();

    const overlay = document.getElementById('grid-debug-overlay');
    assert.equal(overlay, null, 'overlay should not be created if grid=false');
  });

  test('toggles overlay when Ctrl+G is pressed', () => {
    const gridDebug = setupTestEnvironment('http://localhost/');
    gridDebug.init();

    window.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      ctrlKey: true,
      code: 'KeyG',
      key: 'g',
    }));

    const overlay = document.getElementById('grid-debug-overlay');
    assert.ok(overlay, 'overlay should be created after Ctrl+G');
    assert.equal(overlay.dataset.active, 'true');

    // Toggle again to hide
    window.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      ctrlKey: true,
      code: 'KeyG',
      key: 'g',
    }));
    assert.equal(overlay.dataset.active, 'false');
  });

  test('toggles overlay when Cmd+G (metaKey) is pressed', () => {
    const gridDebug = setupTestEnvironment('http://localhost/');
    gridDebug.init();

    window.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      metaKey: true,
      code: 'KeyG',
      key: 'g',
    }));

    const overlay = document.getElementById('grid-debug-overlay');
    assert.ok(overlay);
    assert.equal(overlay.dataset.active, 'true');
  });

  test('toggles overlay when bare "g" key is pressed outside editable fields', () => {
    const gridDebug = setupTestEnvironment('http://localhost/');
    gridDebug.init();

    window.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      code: 'KeyG',
      key: 'g',
    }));

    const overlay = document.getElementById('grid-debug-overlay');
    assert.ok(overlay);
    assert.equal(overlay.dataset.active, 'true');
  });

  test('does not toggle overlay when typing "g" in an input field', () => {
    const gridDebug = setupTestEnvironment('http://localhost/');
    gridDebug.init();

    const input = document.createElement('input');
    document.body.appendChild(input);

    input.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true,
      code: 'KeyG',
      key: 'g',
    }));

    const overlay = document.getElementById('grid-debug-overlay');
    assert.equal(overlay, null, 'overlay should not trigger when typing in input');
  });

  test('labels follow container tokens when the container resizes without a viewport resize', () => {
    const gridDebug = setupTestEnvironment('http://localhost/?grid');
    let onResize = (): void => {};
    /** Captures the overlay's resize callback so the test can fire it. */
    class ResizeObserverStub {
      constructor(callback: () => void) { onResize = callback; }

      /** Checks that the overlay watches the container itself. */
      observe(element: Element): void { assert.equal(element, document.body); }
    }
    Object.assign(window, { ResizeObserver: ResizeObserverStub });
    gridDebug.init();

    const overlay = document.getElementById('grid-debug-overlay');
    assert.ok(overlay);
    const label = overlay.querySelector('.grid-debug__label');
    assert.ok(label);
    const viewportWidth = window.innerWidth;
    for (const [columns, tier] of [[4, 'mobile'], [8, 'tablet'], [12, 'desktop'], [4, 'mobile']]) {
      overlay.style.setProperty('--grid-cols', String(columns));
      onResize();
      assert.equal(label.textContent, `${columns} cols · ${tier}`);
      assert.equal(window.innerWidth, viewportWidth);
    }
  });
});
