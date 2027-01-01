import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import type { FractalCore, RenderJob } from '../src/ts/posts/fractal-viewer/core.ts';
import type { FractalDefinition } from '../src/ts/posts/fractal-viewer/fractals.ts';

const require = createRequire(import.meta.url);
const createFractalCore: () => FractalCore = require('../src/ts/posts/fractal-viewer/core.ts');
const FRACTALS: FractalDefinition[] = require('../src/ts/posts/fractal-viewer/fractals.ts');
const core = createFractalCore();

const BLACK = [0, 0, 0];
const OUTSIDE = [6, 8, 16];
const IN_SET = [250, 244, 228];
const SQRT3 = Math.sqrt(3);

/** Builds a render job for a single pixel at the origin, with any overrides. */
function makeJob(overrides: Partial<RenderJob>): RenderJob {
  return {
    id: 1,
    fractal: 'mandelbrot',
    palette: 'deco',
    width: 1,
    height: 1,
    cx: 0,
    cy: 0,
    scale: 1e-3,
    zoom: 1,
    step: 1,
    flipY: false,
    density: 0.16,
    maxIter: 500,
    levels: 8,
    y0: 0,
    rows: 1,
    ...overrides,
  };
}

/** Returns the RGB color a fractal gives one world point. */
function colorAt(fractal: string, cx: number, cy: number, overrides: Partial<RenderJob> = {}): number[] {
  const { pixels } = core.renderStrip(makeJob({ fractal, cx, cy, ...overrides }));
  assert.equal(pixels[3], 255, 'every pixel is opaque');
  return Array.from(pixels.slice(0, 3));
}

/** Returns the RGB color of pixel (x, y) in a rendered strip. */
function pixelIn(pixels: Uint8ClampedArray, width: number, x: number, y: number): number[] {
  const offset = (y * width + x) * 4;
  return Array.from(pixels.slice(offset, offset + 3));
}

/** Asserts that two colors match, allowing one step of rounding per channel. */
function assertSameColor(actual: number[], expected: number[]): void {
  const matches = actual.every((channel, index) => Math.abs(channel - expected[index]) <= 1);
  assert.ok(matches, `expected ${actual} to match ${expected}`);
}

/** Asserts which world points belong to an escape-time set, which is painted black. */
function assertMembership(fractal: string, inside: number[][], escaping: number[][]): void {
  inside.forEach(([x, y]) => {
    assert.deepEqual(colorAt(fractal, x, y), BLACK, `(${x}, ${y}) never escapes`);
  });
  escaping.forEach(([x, y]) => {
    assert.notDeepEqual(colorAt(fractal, x, y), BLACK, `(${x}, ${y}) escapes`);
  });
}

describe('escape-time fractals', () => {
  test('the Mandelbrot set holds bounded orbits and colors escaping ones', () => {
    // i cycles through -1+i and -i, so it's bounded without being in the cardioid or the main bulb.
    assertMembership('mandelbrot', [[0, 0], [-1, 0], [0, 1], [-1.3, 0]], [[0.5, 0], [2, 0], [0, 2]]);
  });

  test('the color follows the normalized iteration count', () => {
    // For c = 2 the orbit is 0, 2, 6, 38, 1446, and |1446| is the first past the escape radius.
    const smoothCount = 5 - Math.log2(Math.log(1446));
    const density = 0.5001 / Math.sqrt(smoothCount);
    assertSameColor(colorAt('mandelbrot', 2, 0, { density }), [238, 226, 196]);
    assertSameColor(colorAt('mandelbrot', 2, 0, { density: 0 }), [8, 12, 28]);
  });

  test('a slow escape needs a large enough iteration budget', () => {
    assert.deepEqual(colorAt('mandelbrot', 0.26, 0, { maxIter: 10 }), BLACK);
    assert.notDeepEqual(colorAt('mandelbrot', 0.26, 0, { maxIter: 200 }), BLACK);
  });

  test('the Julia set iterates from the pixel with a fixed constant', () => {
    // One solution of z = z^2 + c for c = -0.8 + 0.156i: the orbit never leaves it.
    const realPart = 1 + 3.2;
    const imaginaryPart = -4 * 0.156;
    const modulus = Math.hypot(realPart, imaginaryPart);
    const rootReal = Math.sqrt((modulus + realPart) / 2);
    const rootImaginary = -Math.sqrt((modulus - realPart) / 2);
    const fixedPoint = [(1 + rootReal) / 2, rootImaginary / 2];
    assertMembership('julia', [fixedPoint], [[2, 0], [0, 1]]);
    assertSameColor(colorAt('julia', 0.3, 0.7), colorAt('julia', -0.3, -0.7));
  });

  test('the Burning Ship differs above and below the real axis', () => {
    assertMembership('burning-ship', [[0, 0], [-1, 0], [0, -1]], [[0, 1], [2, 0]]);
    assert.deepEqual(colorAt('burning-ship', 0, 1, { flipY: true }), BLACK, 'flipping mirrors the imaginary axis');
  });

  test('the Tricorn has threefold rotational symmetry', () => {
    assertMembership('tricorn', [[0, 0], [-1, 0]], [[0, 1], [0, -1], [2, 0]]);
    const [x, y] = [0.9, 0.4];
    const rotatedX = -x / 2 - (y * SQRT3) / 2;
    const rotatedY = (x * SQRT3) / 2 - y / 2;
    assertSameColor(colorAt('tricorn', rotatedX, rotatedY), colorAt('tricorn', x, y));
  });

  test('the Celtic Mandelbrot loses the Mandelbrot point at i', () => {
    assertMembership('celtic', [[0, 0], [-1, 0]], [[0, 1], [0, -1], [2, 0]]);
  });

  test('the cubic Multibrot meets the real axis at two over three root three', () => {
    const edge = 2 / (3 * SQRT3);
    assertMembership(
      'multibrot',
      [[edge - 0.005, 0], [0.005 - edge, 0], [0, 1]],
      [[edge + 0.05, 0], [-edge - 0.05, 0]],
    );
  });

  test('the Phoenix is mirrored left to right but not top to bottom', () => {
    assertMembership('phoenix', [[0.35, 0.2], [-0.35, 0.2]], [[0.35, -0.2], [2, 0]]);
  });
});

describe('Newton fractal', () => {
  const roots = [[1, 0], [-0.5, SQRT3 / 2], [-0.5, -SQRT3 / 2]];

  test('gives each cube root of one its own color', () => {
    const colors = roots.map(([x, y]) => colorAt('newton', x * 0.95, y * 0.95).join());
    assert.equal(new Set(colors).size, 3);
  });

  test('gives a root the same color as the points around it', () => {
    roots.forEach(([x, y]) => {
      const nearby = colorAt('newton', x + 1e-6, y);
      [0, 1e-12, 1e-9, 1e-8, 1e-7].forEach((distance) => {
        assertSameColor(colorAt('newton', x + distance, y), nearby);
      });
    });
  });

  test('colors a root the same way inside a worker, which gets only the core\'s source', () => {
    const workerCore: FractalCore = vm.runInNewContext(`(${createFractalCore.toString()})()`);
    const { pixels } = workerCore.renderStrip(makeJob({ fractal: 'newton', cx: 1, cy: 0 }));
    assertSameColor(Array.from(pixels.slice(0, 3)), colorAt('newton', 1 + 1e-6, 0));
  });

  test('darkens points that take longer to converge', () => {
    const near = colorAt('newton', 0.9, 0);
    const far = colorAt('newton', 8, 0);
    assert.ok(far[1] < near[1], `${far} should be darker than ${near}`);
  });

  test('paints points that never converge black', () => {
    assert.deepEqual(colorAt('newton', 0, 0), BLACK, 'the derivative is zero at the origin');
    assert.deepEqual(colorAt('newton', 8, 0, { maxIter: 2 }), BLACK, 'the budget runs out');
  });
});

describe('self-similar fractals', () => {
  test('the Sierpinski triangle colors each hole by the level that removed it', () => {
    const centroidY = -SQRT3 / 6;
    const largestHole = colorAt('sierpinski', 0, centroidY);
    // Each corner copy is half size, so its hole sits halfway between the corner and the big hole.
    const corners = [[-1, -SQRT3 / 2], [1, -SQRT3 / 2], [0, SQRT3 / 2]];
    const smallerHoles = corners.map(([x, y]) => colorAt('sierpinski', x / 2, (y + centroidY) / 2));

    assert.deepEqual(smallerHoles[1], smallerHoles[0]);
    assert.deepEqual(smallerHoles[2], smallerHoles[0]);
    assert.notDeepEqual(smallerHoles[0], largestHole);
    assert.deepEqual(colorAt('sierpinski', -1, -SQRT3 / 2), IN_SET);
    assert.deepEqual(colorAt('sierpinski', 0, 1), OUTSIDE);
  });

  test('the Sierpinski carpet removes the center square at every scale', () => {
    const center = colorAt('carpet', 0, 0);
    const nextLevel = colorAt('carpet', -2 / 3, -2 / 3);
    assert.deepEqual(colorAt('carpet', 0.3, -0.3), center, 'still in the center square');
    assert.deepEqual(colorAt('carpet', 2 / 3, 0), nextLevel);
    assert.notDeepEqual(nextLevel, center);
    assert.deepEqual(colorAt('carpet', -1, -1), IN_SET);
    assert.deepEqual(colorAt('carpet', 1.1, 0), OUTSIDE);
    assert.deepEqual(colorAt('carpet', 0, -1.1), OUTSIDE);
  });

  test('shapes resolve at least four levels however few are asked for', () => {
    const smallHole = 2 * (0.5 / 27) - 1;
    assert.notDeepEqual(colorAt('carpet', smallHole, smallHole, { levels: 0 }), IN_SET);
  });

  test('the Koch snowflake covers eight fifths of its base triangle', () => {
    const size = 200;
    const span = 2.6;
    const { pixels } = core.renderStrip(makeJob({
      fractal: 'koch', width: size, height: size, rows: size, scale: span / size,
    }));
    let covered = 0;
    for (let index = 0; index < size * size; index += 1) {
      if (pixelIn(pixels, size, index, 0).join() !== OUTSIDE.join()) covered += 1;
    }
    const area = covered * (span / size) ** 2;
    assert.ok(Math.abs(area - (8 / 5) * SQRT3) < 0.02, `area was ${area}`);
  });

  test('the Koch snowflake colors its bumps apart from its base triangle', () => {
    const base = colorAt('koch', 0, 0);
    const bump = colorAt('koch', 0, -0.7);
    assert.notDeepEqual(bump, base);
    assert.notDeepEqual(bump, OUTSIDE);
    assert.deepEqual(colorAt('koch', 1.1, 1.1), OUTSIDE);
  });

  test('the dragon curve fills its known bounding box', () => {
    const size = 120;
    const span = 2;
    const [cx, cy] = [5 / 12, 1 / 6];
    const { pixels } = core.renderStrip(makeJob({
      fractal: 'dragon', width: size, height: size, rows: size, scale: span / size, cx, cy,
    }));
    const xs: number[] = [];
    const ys: number[] = [];
    for (let index = 0; index < size * size; index += 1) {
      if (pixelIn(pixels, size, index, 0).join() !== OUTSIDE.join()) {
        xs.push(cx + ((index % size) + 0.5 - size / 2) * (span / size));
        ys.push(cy - (Math.floor(index / size) + 0.5 - size / 2) * (span / size));
      }
    }
    const bounds = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    [-1 / 3, 7 / 6, -1 / 3, 2 / 3].forEach((expected, index) => {
      assert.ok(Math.abs(bounds[index] - expected) < 0.04, `bounds were ${bounds}`);
    });
  });

  test('the dragon curve is colored by position along it', () => {
    // Three palette cycles run along the curve, so its start is at 0 and its middle fold at 1.5.
    assertSameColor(colorAt('dragon', 0, 0, { scale: 1e-6 }), [8, 12, 28]);
    assertSameColor(colorAt('dragon', 0.5, 0.5, { scale: 1e-6 }), [238, 226, 196]);
  });
});

describe('strips and palettes', () => {
  test('a strip matches the same rows of a full render', () => {
    const view = { width: 16, height: 12, cx: -0.65, scale: 2.6 / 12 };
    const full = core.renderStrip(makeJob({ ...view, rows: 12 }));
    const strip = core.renderStrip(makeJob({ ...view, id: 7, y0: 6, rows: 4 }));

    assert.deepEqual(
      { id: strip.id, y0: strip.y0, rows: strip.rows, width: strip.width },
      { id: 7, y0: 6, rows: 4, width: 16 },
    );
    assert.deepEqual(strip.pixels, full.pixels.slice(6 * 16 * 4, 10 * 16 * 4));
  });

  test('preview passes fill whole blocks, including the cut-off ones at the edges', () => {
    const width = 8;
    const { pixels } = core.renderStrip(makeJob({ width, height: 5, rows: 5, step: 3, scale: 0.5 }));
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const corner = pixelIn(pixels, width, x - (x % 3), y - (y % 3));
        assert.deepEqual(pixelIn(pixels, width, x, y), corner);
        assert.equal(pixels[(y * width + x) * 4 + 3], 255);
      }
    }
  });

  test('every palette wraps around without a seam and starts at its first color', () => {
    const palettes = Object.entries(core.PALETTES);
    assert.equal(palettes.length, 5);
    palettes.forEach(([palette, stops]) => {
      assert.deepEqual(stops[0].slice(1), stops[stops.length - 1].slice(1), `${palette} is cyclic`);
      assert.deepEqual(colorAt('mandelbrot', 2, 0, { palette, density: 0 }), stops[0].slice(1));
    });
  });

  test('an unknown palette falls back to deco', () => {
    assert.deepEqual(colorAt('julia', 1, 1, { palette: 'neon' }), colorAt('julia', 1, 1));
  });
});

describe('fractal catalog', () => {
  test('lists twelve distinct fractals in two groups', () => {
    assert.equal(new Set(FRACTALS.map(({ id }) => id)).size, 12);
    assert.deepEqual([...new Set(FRACTALS.map(({ group }) => group))], ['Escape-time', 'Self-similar']);
  });

  test('every default view shows its fractal rather than a flat color', () => {
    const size = 24;
    FRACTALS.forEach((definition) => {
      const { pixels } = core.renderStrip(makeJob({
        fractal: definition.id,
        width: size,
        height: size,
        rows: size,
        cx: definition.view.cx,
        cy: definition.view.cy,
        scale: definition.view.span / size,
        flipY: definition.flipY ?? false,
        maxIter: definition.iter?.base ?? 0,
      }));
      const colors = new Set<string>();
      for (let index = 0; index < size * size; index += 1) colors.add(pixelIn(pixels, size, index, 0).join());
      assert.ok(colors.size >= 3, `${definition.id} rendered ${colors.size} colors`);
    });
  });

  test('equations typeset the iteration with subscripts and powers', () => {
    const mandelbrot = FRACTALS.find(({ id }) => id === 'mandelbrot');
    assert.equal(mandelbrot?.equation, '<i>z</i><sub>n+1</sub> = <i>z</i><sub>n</sub><sup>2</sup> + <i>c</i>');
  });
});
