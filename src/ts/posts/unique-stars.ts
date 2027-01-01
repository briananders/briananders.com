const { log } = require('../_modules/log.ts');
const ready = require('../_modules/document-ready.ts');

ready.document(() => {
  const nInputEl = document.getElementById('n') as HTMLInputElement | null;
  const answerTagEl = document.querySelector('answer');
  const answerArrayTagEl = document.querySelector('answer-array');
  const arrows = document.querySelectorAll<HTMLButtonElement>('#up-and-down button');
  const canvasEl = document.getElementById('star') as HTMLCanvasElement | null;
  if (!nInputEl || !answerTagEl || !answerArrayTagEl || !canvasEl) {
    return;
  }
  const context = canvasEl.getContext('2d');
  if (!context) {
    return;
  }

  const nInput = nInputEl;
  const answerTag = answerTagEl;
  const answerArrayTag = answerArrayTagEl;
  const canvas = canvasEl;
  const canvasContext = context;

  canvas.width = 1000;
  canvas.height = 1000;
  let currentConfig: [number, number] = [0, 0];

  const FILL_STYLE = '#ffffff';

  /**
   * Converts degrees into radians.
   *
   * @param {number} [deg=0] - Angle in degrees.
   * @returns {number} Angle in radians.
   */
  function degreesToRadians(deg = 0): number {
    return (deg * (2 * Math.PI)) / 360;
  }

  // function radiansToDegrees(radians = 0) {
  //   return (radians * 360) / (2 * Math.PI);
  // }

  /**
   * Clears the full canvas drawing surface.
   *
   * @returns {void}
   */
  function clearCanvas(): void {
    canvasContext.clearRect(0, 0, canvas.width, canvas.height);
  }

  /**
   * Computes the vertical scroll offset needed to center the canvas on screen.
   *
   * @returns {number} Y scroll offset in pixels.
   */
  function scrollValue(): number {
    return window.pageYOffset + canvas.getBoundingClientRect().top - 80;
  }

  /**
   * Smoothly scrolls the window to the canvas position.
   *
   * @returns {void}
   */
  function scroll(): void {
    window.scrollTo({
      top: scrollValue(),
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  /**
   * Computes the [x, y] coordinates of n equally spaced points on the circumference of a circle.
   *
   * @param {number} n - Number of vertices on the outer circle.
   * @returns {Array<[number, number]>} Array of [x, y] vertex coordinate pairs.
   */
  function getStarPoints(n: number): Array<[number, number]> {
    const points: Array<[number, number]> = [];
    const r = canvas.width / 2;
    const cx = r;
    const cy = r;
    const degreeMax = 360;
    const step = degreeMax / n;
    for (let i = 0; i < n; i++) {
      const a = degreesToRadians(step * i);
      /*
        Where r is the radius, cx,cy the origin, and a the angle.

        That’s pretty easy to adapt into any language with basic trig functions.
        Note that most languages will use radians for the angle in trig functions,
        so rather than cycling through 0..360 degrees,
        you're cycling through 0..2PI radians.
      */
      const x = cx + (r * Math.cos(a));
      const y = cy + (r * Math.sin(a));
      points.push([x, y]);
    }
    return points;
  }

  /**
   * Generates the ordered vertex coordinates connecting points at intervals of `step`.
   *
   * @param {number} n - Total number of vertices.
   * @param {number} step - Step stride between connected vertices.
   * @returns {Array<[number, number]>} Ordered list of vertex coordinates forming the star polygon
   * path.
   */
  function getOrderedPoints(n: number, step: number): Array<[number, number]> {
    const points = getStarPoints(n);
    const star = new Array<number>(n).fill(0);
    let index = 0;
    const orderedPoints: Array<[number, number]> = [];

    while (star[index] !== 1) {
      orderedPoints.push(points[index]);
      star[index] = 1;
      index = (index + step) % n; // mod for wrapping
    }

    orderedPoints.push(points[0]);

    return orderedPoints;
  }

  /**
   * Animates drawing the connected star lines on the canvas one segment at a time.
   *
   * @param {number} n - Number of vertices.
   * @param {number} step - Step interval for connecting vertices.
   * @returns {void}
   */
  function drawStar(n: number, step: number): void {
    log(`drawStar(${n}, ${step})`);
    const points = getOrderedPoints(n, step);
    let i = 1;

    /**
     * Draws a line segment between points indexed at a and b.
     *
     * @param {number} a - Starting point index.
     * @param {number} b - Ending point index.
     */
    function drawLine(a: number, b: number): void {
      const [xa, ya] = points[a];
      const [xb, yb] = points[b];
      canvasContext.beginPath();
      canvasContext.fillStyle = FILL_STYLE;
      canvasContext.strokeStyle = FILL_STYLE;
      canvasContext.moveTo(xa, ya);
      canvasContext.lineTo(xb, yb);
      canvasContext.stroke();
      canvasContext.closePath();
    }

    clearCanvas();

    /**
     * Animation frame handler that incrementally renders each star segment.
     */
    function drawLines(): void {
      const [cn, cstep] = currentConfig;
      if (i < points.length && cn === n && cstep === step) {
        drawLine(i - 1, i);
        i++;
        window.requestAnimationFrame(drawLines);
      }
    }

    drawLines();
  }

  /**
   * Tests whether connecting vertices with a step stride visits all vertices (forming a full star
   * polygon).
   *
   * @param {number} length - Number of vertices (n).
   * @param {number} step - Step size between connected vertices.
   * @returns {boolean} True if all vertices are visited without premature closure.
   */
  function calculateStars(length: number, step: number): boolean {
    let index = 0;
    const star = new Array<number>(length).fill(0);
    while (star[index] !== 1) {
      star[index] = 1;
      index = (index + step) % length; // mod for wrapping
    }
    return !star.includes(0);
  }

  /**
   * Evaluates valid star configurations for the current N value, updates UI, and triggers
   * rendering.
   *
   * @returns {void}
   */
  function go(): void {
    const n = Number(nInput.value);

    if (n > 20000) {
      nInput.value = '20000';
      return;
    }

    const answers: number[] = [];
    for (let i = 2; i < n / 2; i++) {
      if (calculateStars(n, i)) {
        answers.push(i);
      }
    }

    const starOptions = answers.map((step) => `<option value='${step}'>${step}</option>`);

    answerTag.innerHTML = `${answers.length} unique star${answers.length === 1 ? '' : 's'}`;
    if (starOptions.length) {
      answerArrayTag.innerHTML = `<select aria-label="Star pattern rule" data-n="${n}">${starOptions.join('')}<select>`;

      const select = answerArrayTag.querySelector<HTMLSelectElement>('select');
      if (select) {
        select.addEventListener('change', () => {
          const step = select.value;
          const length = select.dataset.n;

          currentConfig = [Number(length), Number(step)];

          drawStar(...currentConfig);

          scroll();
        });
      }
    } else {
      answerArrayTag.innerHTML = '';
    }

    if (answers.length) {
      currentConfig = [n, answers[0]];
      drawStar(...currentConfig);
    } else {
      clearCanvas();
    }
  }

  /**
   * Registers event listeners for input changes and increment/decrement button clicks.
   *
   * @returns {void}
   */
  function addEventListeners(): void {
    nInput.addEventListener('change', go);
    arrows.forEach((arrow) => {
      arrow.addEventListener('click', () => {
        nInput.value = String(Number(nInput.value) + Number(arrow.value));
        if (Number(nInput.value) > 20000) {
          nInput.value = '20000';
        } else if (Number(nInput.value) < 5) {
          nInput.value = '5';
        }
        go();
      });
    });
  }

  /**
   * Reads a `#step/length` hash, accepting any pair that can be drawn.
   *
   * @param {string} hash - URL hash, including the leading `#`.
   * @returns {[number, number] | null} Number of vertices and step, or null if the hash can't be
   * drawn.
   */
  function parseStarHash(hash: string): [number, number] | null {
    const match = hash.match(/^#(\d+)\/(\d+)$/);
    if (!match) return null;

    const step = Number(match[1]);
    const length = Number(match[2]);
    if (length < Number(nInput.min) || length > Number(nInput.max)) return null;
    // A step with hundreds of digits becomes Infinity, which matches no point on the circle.
    if (!Number.isSafeInteger(step)) return null;
    // A multiple of the length lands back on the first point, so there is no line to draw.
    if (step % length === 0) return null;

    return [length, step];
  }

  /**
   * Reads URL hash parameters to restore saved star configuration if provided.
   *
   * @returns {void}
   */
  function checkHash(): void {
    const config = parseStarHash(window.location.hash);
    if (config) {
      nInput.value = String(config[0]);

      setTimeout(() => {
        currentConfig = config;
        drawStar(...currentConfig);

        scroll();
      }, 10);
    }
  }

  checkHash();

  addEventListeners();
  go();
});
