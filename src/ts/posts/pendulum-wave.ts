const ready = require('../_modules/document-ready.ts');
const windowResize = require('../_modules/window-resize.ts');

const WIDTH = 1000;
const HEIGHT = 1000;
const PIVOT_Y = 50;
const T_CYCLE = 60;
const N_BASE = 20;
const THETA_MAX = Math.PI / 4;
const CENTER_X = WIDTH / 2;
const PULSE_DURATION = 0.22;

// A major scale frequencies across octaves (A2–A6)
// A, B, C#, D, E, F#, G#
const A_MAJOR_TONES = [
  110.00, // A2
  123.47, // B2
  138.59, // C#3
  146.83, // D3
  164.81, // E3
  185.00, // F#3
  207.65, // G#3
  220.00, // A3
  246.94, // B3
  277.18, // C#4
  293.66, // D4
  329.63, // E4
  369.99, // F#4
  415.30, // G#4
  440.00, // A4
  493.88, // B4
  554.37, // C#5
  587.33, // D5
  659.26, // E5
  739.99, // F#5
  830.61, // G#5
  880.00, // A5
  987.77, // B5
  1108.73, // C#6
  1174.66, // D6
  1318.51, // E6
  1479.98, // F#6
  1661.22, // G#6
  1760.00 // A6
];

let canvas!: HTMLCanvasElement;
let ctx!: CanvasRenderingContext2D;
let paused = false;
let time = 0;
let lastTimestamp: number | null = null;
let speed = 0.2;
let numPendulums = 15;
let trails = false;
let animationId: number | null = null;
let audioCtx: AudioContext | null = null;
let reverbSend: ConvolverNode | null = null;
let dryBus: GainNode | null = null;
let compressor: DynamicsCompressorNode | null = null;

let startButton!: HTMLButtonElement;
let pauseButton!: HTMLButtonElement;
let resetButton!: HTMLButtonElement;
let countSlider!: HTMLInputElement;
let countOutput!: HTMLElement;
let speedSlider!: HTMLInputElement;
let speedOutput!: HTMLElement;
let trailsCheckbox!: HTMLInputElement;

// Track previous bob X positions for crossing detection
let prevBobX: Array<number | undefined> = [];
let pulseRemaining: number[] = [];

/**
 * Returns the tone frequency for pendulum i.
 * Longest pendulum (i=0) gets the lowest tone; shortest gets the highest.
 *
 * @param {number} i - Pendulum index (0-based).
 * @returns {number} Frequency in Hz.
 */
function getTone(i: number): number {
  const toneCount = A_MAJOR_TONES.length;
  // Map pendulum index across available tones
  const toneIndex = Math.round((i / (numPendulums - 1 || 1)) * (toneCount - 1));
  return A_MAJOR_TONES[toneIndex];
}

/**
 * Builds the persistent audio graph: shared convolver reverb, dry/wet buses,
 * and a compressor to prevent clipping when many tones overlap.
 */
function buildAudioGraph(): void {
  if (!audioCtx) return;

  const { sampleRate } = audioCtx;
  const length = sampleRate * 8;
  const impulse = audioCtx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let s = 0; s < length; s++) {
      data[s] = ((Math.random() * 2) - 1) * (1 - (s / length)) ** 2;
    }
  }

  const convolver = audioCtx.createConvolver();
  convolver.buffer = impulse;

  // Wet bus: convolver → wet gain → compressor
  const wetGain = audioCtx.createGain();
  wetGain.gain.value = 0.55;
  convolver.connect(wetGain);

  // Dry bus → compressor
  dryBus = audioCtx.createGain();
  dryBus.gain.value = 0.45;

  // Compressor prevents clipping when many tones fire at once
  compressor = audioCtx.createDynamicsCompressor();
  compressor.threshold.value = -18;
  compressor.knee.value = 12;
  compressor.ratio.value = 6;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.25;

  dryBus.connect(compressor);
  wetGain.connect(compressor);
  compressor.connect(audioCtx.destination);

  // reverbSend is where individual tones route their wet signal
  reverbSend = convolver;
}

/**
 * Plays a vibraphone-like tone at the given frequency.
 * Routes through the shared reverb and compressor buses.
 *
 * @param {number} frequency - Tone frequency in Hz.
 * @param {number} pendulumIndex - Index for panning position.
 */
function playTone(frequency: number, pendulumIndex: number): void {
  if (!audioCtx || !dryBus || !reverbSend) return;

  // Resume if iOS suspended the context
  if (audioCtx.state === 'suspended' || (audioCtx.state as string) === 'interrupted') {
    audioCtx.resume();
  }

  const now = audioCtx.currentTime;
  const stopTime = now + 6;

  // Fundamental (sine — vibraphone base)
  const osc = audioCtx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = frequency;

  // Second partial for shimmer
  const osc2 = audioCtx.createOscillator();
  osc2.type = 'sine';
  osc2.frequency.value = frequency * 2;

  // Gain envelopes — fast attack, long decay
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(0.08, now + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 5);

  const gain2 = audioCtx.createGain();
  gain2.gain.setValueAtTime(0, now);
  gain2.gain.linearRampToValueAtTime(0.025, now + 0.003);
  gain2.gain.exponentialRampToValueAtTime(0.001, now + 3);

  // Merge oscillators into a single output node
  const merge = audioCtx.createGain();
  merge.gain.value = 1;
  osc.connect(gain);
  osc2.connect(gain2);
  gain.connect(merge);
  gain2.connect(merge);

  // Stereo panning — fallback to plain gain if StereoPanner unavailable
  let output: AudioNode = merge;
  if (audioCtx.createStereoPanner) {
    const panner = audioCtx.createStereoPanner();
    const pan = ((pendulumIndex / (numPendulums - 1 || 1)) * 1.4) - 0.7;
    panner.pan.value = pan;
    merge.connect(panner);
    output = panner;
  }

  // Route to shared dry bus + reverb send
  output.connect(dryBus);
  output.connect(reverbSend);

  osc.start(now);
  osc2.start(now);
  osc.stop(stopTime);
  osc2.stop(stopTime);

  // Disconnect after tones finish to free resources
  osc.onended = function () {
    osc.disconnect();
    osc2.disconnect();
    gain.disconnect();
    gain2.disconnect();
    merge.disconnect();
    if (output !== merge) output.disconnect();
  };
}

/**
 * Computes HSL color string for a pendulum based on its index.
 *
 * @param {number} i - Pendulum index.
 * @param {number} total - Total number of pendulums.
 * @returns {string} HSL color string.
 */
function pendulumColor(i: number, total: number): string {
  const hue = (i / total) * 280;
  return `hsl(${hue}, 80%, 55%)`;
}

/**
 * Calculates the string length for pendulum i.
 *
 * @param {number} i - Pendulum index (0-based).
 * @returns {number} Effective string length in canvas units.
 */
function pendulumLength(i: number): number {
  const maxLength = HEIGHT - PIVOT_Y - 60;
  const minLength = maxLength * 0.3;
  const fraction = i / (numPendulums - 1 || 1);
  return maxLength - (fraction * (maxLength - minLength));
}

/**
 * Calculates the period for pendulum i.
 *
 * @param {number} i - Pendulum index (0-based).
 * @returns {number} Period in seconds.
 */
function pendulumPeriod(i: number): number {
  return T_CYCLE / (N_BASE + i);
}

/**
 * Computes the bob X position for pendulum i at the current time.
 *
 * @param {number} i - Pendulum index.
 * @returns {number} Bob X coordinate.
 */
function getBobX(i: number): number {
  const period = pendulumPeriod(i);
  const length = pendulumLength(i);
  const theta = THETA_MAX * Math.cos((2 * Math.PI * time) / period);
  return CENTER_X + (length * Math.sin(theta));
}

/**
 * Draws the vertical center line.
 */
function drawCenterLine(): void {
  ctx.beginPath();
  ctx.moveTo(CENTER_X, PIVOT_Y);
  ctx.lineTo(CENTER_X, HEIGHT);
  ctx.strokeStyle = 'rgba(150, 150, 150, 0.25)';
  ctx.lineWidth = 1;
  ctx.setLineDash([8, 6]);
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * Draws a single pendulum at the current time.
 *
 * @param {number} i - Pendulum index.
 */
function drawPendulum(i: number): void {
  const period = pendulumPeriod(i);
  const length = pendulumLength(i);
  const theta = THETA_MAX * Math.cos((2 * Math.PI * time) / period);

  const pivotX = CENTER_X;
  const bobX = pivotX + (length * Math.sin(theta));
  const bobY = PIVOT_Y + (length * Math.cos(theta));
  const pulse = ((pulseRemaining[i] || 0) / PULSE_DURATION) ** 2;
  const bobRadius = 14 * (1 + (0.35 * pulse));

  const color = pendulumColor(i, numPendulums);

  // Draw string
  ctx.beginPath();
  ctx.moveTo(pivotX, PIVOT_Y);
  ctx.lineTo(bobX, bobY);
  ctx.strokeStyle = 'rgba(150, 150, 150, 0.6)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Draw bob
  ctx.beginPath();
  ctx.arc(bobX, bobY, bobRadius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Fast attack and soft decay, synchronized with the tone's onset.
  if (pulse > 0) {
    ctx.strokeStyle = `rgba(255, 255, 255, ${pulse})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

/**
 * Draws the pivot bar at the top.
 */
function drawPivot(): void {
  const barWidth = WIDTH * 0.6;
  const barX = (WIDTH - barWidth) / 2;

  ctx.beginPath();
  ctx.rect(barX, PIVOT_Y - 8, barWidth, 8);
  ctx.fillStyle = 'rgba(120, 120, 120, 0.8)';
  ctx.fill();
}

/**
 * Checks each pendulum for center-line crossings and triggers tones and pulses.
 */
function checkCrossings(): void {
  for (let i = 0; i < numPendulums; i++) {
    const currentX = getBobX(i);
    const prev = prevBobX[i];

    if (prev !== undefined) {
      // Crossed center line if previous and current are on opposite sides
      if ((prev < CENTER_X && currentX >= CENTER_X)
        || (prev > CENTER_X && currentX <= CENTER_X)) {
        playTone(getTone(i), i);
        pulseRemaining[i] = PULSE_DURATION;
      }
    }

    prevBobX[i] = currentX;
  }
}

/**
 * Main render function — clears canvas and draws all pendulums.
 */
function render(): void {
  if (trails) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  } else {
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
  }

  drawPivot();
  drawCenterLine();

  for (let i = 0; i < numPendulums; i++) {
    drawPendulum(i);
  }
}

/**
 * Animation loop driven by requestAnimationFrame.
 *
 * @param {number} timestamp - DOMHighResTimeStamp from rAF.
 */
function animate(timestamp: number): void {
  if (lastTimestamp === null) {
    lastTimestamp = timestamp;
  }

  const dt = (timestamp - lastTimestamp) / 1000;
  lastTimestamp = timestamp;

  time += dt * speed;

  // Use real elapsed time so pulses stay crisp at every simulation speed.
  pulseRemaining = pulseRemaining.map((remaining) => Math.max(0, remaining - dt));

  checkCrossings();
  render();

  if (!paused) {
    animationId = window.requestAnimationFrame(animate);
  } else {
    // Start can run one frame while paused. Clear its ID so Play can start the loop.
    animationId = null;
  }
}

/**
 * Starts or resumes the animation loop.
 */
function startAnimation(): void {
  if (animationId) return;
  lastTimestamp = null;
  animationId = window.requestAnimationFrame(animate);
}

/**
 * Stops the animation loop.
 */
function stopAnimation(): void {
  if (animationId) {
    window.cancelAnimationFrame(animationId);
    animationId = null;
  }
}

/**
 * Toggles play/pause state.
 */
function togglePause(): void {
  paused = !paused;

  if (paused) {
    stopAnimation();
    pauseButton.textContent = 'Play';
  } else {
    // Resume audio context if iOS suspended it
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    startAnimation();
    pauseButton.textContent = 'Pause';
  }
}

/**
 * Resets the simulation to t=0.
 */
function resetSimulation(): void {
  time = 0;
  lastTimestamp = null;
  prevBobX = [];
  pulseRemaining = [];

  if (paused) {
    render();
  }
}

/**
 * Resizes canvas dimensions.
 */
function setCanvasDimensions(): void {
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
}

/**
 * Initializes Web Audio API context and reverb buffer, then starts animation.
 */
function startWithAudio(): void {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    return;
  }
  audioCtx = new AudioContextClass();

  // Build graph synchronously — do not gate on resume() promise
  // which may never resolve on some iOS versions
  buildAudioGraph();

  // iOS Safari: play a silent buffer to unlock, then resume
  const unlock = audioCtx.createBuffer(1, 1, audioCtx.sampleRate);
  const src = audioCtx.createBufferSource();
  src.buffer = unlock;
  src.connect(audioCtx.destination);
  src.start(0);
  if (audioCtx.state !== 'running') {
    audioCtx.resume();
  }

  startButton.style.display = 'none';
  startAnimation();
}

/**
 * Binds UI event listeners for controls.
 */
function addEventListeners(): void {
  startButton.addEventListener('click', startWithAudio);
  pauseButton.addEventListener('click', togglePause);
  resetButton.addEventListener('click', resetSimulation);

  countSlider.addEventListener('input', () => {
    numPendulums = parseInt(countSlider.value, 10);
    countOutput.textContent = String(numPendulums);
    prevBobX = [];
    pulseRemaining = [];
  });

  speedSlider.addEventListener('input', () => {
    speed = parseFloat(speedSlider.value);
    speedOutput.textContent = `${speed}x`;
  });

  trailsCheckbox.addEventListener('change', () => {
    trails = trailsCheckbox.checked;
  });

  windowResize(() => {
    setCanvasDimensions();
    if (paused) render();
  });
}

/**
 * Initializes DOM references, canvas, event listeners, and renders initial frame.
 */
function initialize(): void {
  const canvasEl = document.getElementById('canvas') as HTMLCanvasElement | null;
  const startButtonEl = document.getElementById('start-button') as HTMLButtonElement | null;
  const pauseButtonEl = document.getElementById('pause-button') as HTMLButtonElement | null;
  const resetButtonEl = document.getElementById('reset-button') as HTMLButtonElement | null;
  const countSliderEl = document.getElementById('pendulum-count') as HTMLInputElement | null;
  const countOutputEl = document.getElementById('pendulum-count-value');
  const speedSliderEl = document.getElementById('speed') as HTMLInputElement | null;
  const speedOutputEl = document.getElementById('speed-value');
  const trailsCheckboxEl = document.getElementById('trails') as HTMLInputElement | null;

  if (
    !canvasEl
    || !startButtonEl
    || !pauseButtonEl
    || !resetButtonEl
    || !countSliderEl
    || !countOutputEl
    || !speedSliderEl
    || !speedOutputEl
    || !trailsCheckboxEl
  ) {
    return;
  }

  const context = canvasEl.getContext('2d');
  if (!context) {
    return;
  }

  canvas = canvasEl;
  ctx = context;
  startButton = startButtonEl;
  pauseButton = pauseButtonEl;
  resetButton = resetButtonEl;
  countSlider = countSliderEl;
  countOutput = countOutputEl;
  speedSlider = speedSliderEl;
  speedOutput = speedOutputEl;
  trailsCheckbox = trailsCheckboxEl;

  setCanvasDimensions();
  addEventListeners();

  // Render initial static frame; animation starts on Start click
  render();
}

ready.document(initialize);
