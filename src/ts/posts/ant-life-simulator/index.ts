import type { Ant, Simulation as SimulationInstance } from './_simulation.ts';

const ready = require('../../_modules/document-ready.ts');
const windowResize = require('../../_modules/window-resize.ts');
const noAnimations = require('../../_modules/no-animations.ts');

const { Simulation, keepTurns, parseRule, MAX_COLORS }: {
  Simulation: new (size: number, rule: string) => SimulationInstance;
  keepTurns: (text: string) => string;
  parseRule: (text: string) => string | null;
  MAX_COLORS: number;
} = require('./_simulation.ts');

const BOARD_SIZE = 160;
const MAX_ANTS = 16;
const STEPS_PER_SECOND = [1, 4, 15, 60, 240, 960, 3840, 15360];
/** Longest gap between frames to make up for, so returning to a hidden tab doesn't freeze the page. */
const MAX_FRAME_SECONDS = 0.1;

const RULE_HELP = 'Use 2 to 12 letters, each L or R.';

const ANT_COLOR = '--color-primary-500';
/** One design token per color a rule can use. The first is the blank board. */
const SQUARE_COLORS = [
  '--color-surface-1',
  '--color-text',
  '--color-accent-teal',
  '--color-info',
  '--color-accent-plum',
  '--color-danger',
  '--color-warning',
  '--color-accent-lime',
  '--color-primary-700',
  '--color-text-subtle',
  '--color-primary-100',
  '--color-border-strong'
];

/** Finds an element the page can't work without. */
function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Reads a design token's value, since a canvas can't use CSS variables. */
function readToken(name: string): string {
  return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Wires the simulation to the page's canvas and controls. */
function start(): void {
  const board = byId<HTMLCanvasElement>('board');
  const context = board.getContext('2d')!;
  const playButton = byId<HTMLButtonElement>('play');
  const addAntButton = byId<HTMLButtonElement>('add-ant');
  const presetSelect = byId<HTMLSelectElement>('preset');
  const ruleInput = byId<HTMLInputElement>('rule');
  const ruleError = byId('rule-error');
  const ruleKey = byId('rule-key');
  const speedInput = byId<HTMLInputElement>('speed');
  const speedValue = byId('speed-value');
  const stepCount = byId('step-count');
  const antCount = byId('ant-count');

  const antColor = readToken(ANT_COLOR);
  const squareColors = SQUARE_COLORS.map(readToken);

  let simulation: SimulationInstance;
  let squarePixels = 0;
  let stepsPerSecond = 0;
  let frameId: number | null = null;
  let lastFrameTime: number | null = null;
  // Part of a step left over from earlier frames, for speeds below one step per frame.
  let stepsOwed = 0;

  /** Draws one square. Squares past an edge fall outside the canvas, so they draw nothing. */
  function drawSquare(x: number, y: number): void {
    context.fillStyle = squareColors[simulation.colorAt(x, y)];
    context.fillRect(x * squarePixels, y * squarePixels, squarePixels, squarePixels);
  }

  /** Draws an ant as an arrowhead a little bigger than its square, so it stands out and shows its heading. */
  function drawAnt({ x, y, heading }: Ant): void {
    const centerX = (x + 0.5) * squarePixels;
    const centerY = (y + 0.5) * squarePixels;
    const angle = (heading - 1) * (Math.PI / 2);
    const corners = [0, 2.5, -2.5].map((turn) => [
      centerX + Math.cos(angle + turn) * squarePixels * 1.4,
      centerY + Math.sin(angle + turn) * squarePixels * 1.4
    ]);
    context.fillStyle = antColor;
    context.beginPath();
    context.moveTo(corners[0][0], corners[0][1]);
    context.lineTo(corners[1][0], corners[1][1]);
    context.lineTo(corners[2][0], corners[2][1]);
    context.fill();
  }

  /** Restores the squares an ant's arrowhead overlaps. */
  function eraseAnt({ x, y }: Ant): void {
    for (let offsetY = -1; offsetY <= 1; offsetY++) {
      for (let offsetX = -1; offsetX <= 1; offsetX++) drawSquare(x + offsetX, y + offsetY);
    }
  }

  /** Redraws the whole board. */
  function drawBoard(): void {
    context.fillStyle = squareColors[0];
    context.fillRect(0, 0, board.width, board.height);
    for (let y = 0; y < BOARD_SIZE; y++) {
      for (let x = 0; x < BOARD_SIZE; x++) {
        if (simulation.colorAt(x, y) !== 0) drawSquare(x, y);
      }
    }
    simulation.ants.forEach(drawAnt);
  }

  /** Updates the step and ant counts. */
  function showCounts(): void {
    stepCount.textContent = simulation.steps.toLocaleString('en-US');
    antCount.textContent = String(simulation.ants.length);
    addAntButton.disabled = simulation.ants.length >= MAX_ANTS;
  }

  /** Runs several steps, redrawing only the squares they touched. */
  function advance(count: number): void {
    if (count === 0) return;
    simulation.ants.forEach(eraseAnt);
    const touched = new Set<number>();
    for (let step = 0; step < count; step++) {
      // A step only recolors the squares the ants stand on when it begins.
      simulation.ants.forEach(({ x, y }) => touched.add(y * BOARD_SIZE + x));
      simulation.step();
    }
    touched.forEach((square) => drawSquare(square % BOARD_SIZE, Math.floor(square / BOARD_SIZE)));
    simulation.ants.forEach(drawAnt);
    showCounts();
  }

  /** Runs the steps due since the last frame. */
  function runFrame(time: number): void {
    if (lastFrameTime !== null) {
      const seconds = Math.min((time - lastFrameTime) / 1000, MAX_FRAME_SECONDS);
      stepsOwed += seconds * stepsPerSecond;
      const wholeSteps = Math.floor(stepsOwed);
      stepsOwed -= wholeSteps;
      advance(wholeSteps);
    }
    lastFrameTime = time;
    frameId = window.requestAnimationFrame(runFrame);
  }

  /** Shows what the play button will do next. */
  function showPlaying(isPlaying: boolean): void {
    playButton.classList.toggle('play', !isPlaying);
    playButton.classList.toggle('pause', isPlaying);
    playButton.textContent = 'Play';
    if (isPlaying) playButton.textContent = 'Pause';
  }

  /** Starts the animation. */
  function play(): void {
    lastFrameTime = null;
    frameId = window.requestAnimationFrame(runFrame);
    showPlaying(true);
  }

  /** Stops the animation, if it's running. */
  function pause(): void {
    if (frameId !== null) window.cancelAnimationFrame(frameId);
    frameId = null;
    showPlaying(false);
  }

  /** Starts over with a blank board and one ant in the middle. */
  function restart(rule: string): void {
    simulation = new Simulation(BOARD_SIZE, rule);
    simulation.addAnt(BOARD_SIZE / 2, BOARD_SIZE / 2);
    stepsOwed = 0;
    drawBoard();
    showCounts();
  }

  /** Adds an ant unless the board is full. */
  function addAnt(x: number, y: number): void {
    if (simulation.ants.length >= MAX_ANTS) return;
    simulation.addAnt(x, y);
    drawAnt(simulation.ants[simulation.ants.length - 1]);
    showCounts();
  }

  /** Finds the row or column under a click, keeping clicks on the border on the board. */
  function squareAt(offset: number): number {
    const square = Math.floor((offset / board.clientWidth) * BOARD_SIZE);
    return Math.max(0, Math.min(BOARD_SIZE - 1, square));
  }

  /** Lists each color with the turn it causes. */
  function showRuleKey(rule: string): void {
    ruleKey.replaceChildren(...rule.split('').map((turn, color) => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.setProperty('--swatch', squareColors[color]);
      item.append(swatch, turn);
      return item;
    }));
  }

  /** Shows a message about the rule box, or clears it when the message is empty. */
  function showRuleMessage(message: string, isInvalid: boolean): void {
    ruleInput.setAttribute('aria-invalid', String(isInvalid));
    ruleError.textContent = message;
  }

  /** Shows a rule in every control and starts over with it. */
  function applyRule(rule: string): void {
    const isPreset = Array.from(presetSelect.options).some(({ value }) => value === rule);
    presetSelect.value = '';
    if (isPreset) presetSelect.value = rule;
    ruleInput.value = rule;
    showRuleMessage('', false);
    showRuleKey(rule);
    restart(rule);
  }

  /** Removes characters a rule can't contain, keeping the cursor between the same letters. */
  function removeOtherCharacters(): void {
    const cursor = ruleInput.selectionStart ?? ruleInput.value.length;
    const lettersBeforeCursor = keepTurns(ruleInput.value.slice(0, cursor)).length;
    ruleInput.value = keepTurns(ruleInput.value);
    ruleInput.setSelectionRange(lettersBeforeCursor, lettersBeforeCursor);
  }

  /** Checks the rule while it's being typed. One that's too short may just be unfinished, so it isn't flagged yet. */
  function checkTyping(): void {
    const typed = ruleInput.value;
    // Setting the value moves the cursor, so leave it alone when there's nothing to remove.
    const hasOtherCharacters = keepTurns(typed) !== typed;
    if (hasOtherCharacters) removeOtherCharacters();

    if (ruleInput.value.length > MAX_COLORS) showRuleMessage(RULE_HELP, true);
    else if (hasOtherCharacters) showRuleMessage('Rules can only contain L and R.', false);
    else showRuleMessage('', false);
  }

  /** Applies the typed rule, or explains what's wrong with it. */
  function applyTypedRule(): void {
    const rule = parseRule(ruleInput.value);
    if (rule === null) {
      showRuleMessage(RULE_HELP, true);
      return;
    }
    applyRule(rule);
  }

  /** Applies the chosen pattern. Custom has no rule of its own, so it changes nothing. */
  function applyPreset(): void {
    if (presetSelect.value !== '') applyRule(presetSelect.value);
  }

  /** Reads the speed slider. */
  function updateSpeed(): void {
    stepsPerSecond = STEPS_PER_SECOND[Number(speedInput.value)];
    let unit = 'steps/s';
    if (stepsPerSecond === 1) unit = 'step/s';
    const label = `${stepsPerSecond.toLocaleString('en-US')} ${unit}`;
    speedValue.textContent = label;
    // The slider's own value is only a position from 0 to 7.
    speedInput.setAttribute('aria-valuetext', label);
  }

  /** Matches the canvas to its size on screen, in whole pixels per square so every square is the same size. */
  function fitCanvas(): void {
    const screenPixels = board.clientWidth * (window.devicePixelRatio || 1);
    const newSquarePixels = Math.max(1, Math.ceil(screenPixels / BOARD_SIZE));
    // Setting a canvas's size clears it, so skip it when nothing changes.
    if (newSquarePixels === squarePixels) return;
    squarePixels = newSquarePixels;
    board.width = BOARD_SIZE * squarePixels;
    board.height = BOARD_SIZE * squarePixels;
    drawBoard();
  }

  /** Connects the controls. */
  function addEventListeners(): void {
    windowResize(fitCanvas);
    playButton.addEventListener('click', () => {
      if (frameId === null) play();
      else pause();
    });
    byId('step').addEventListener('click', () => {
      pause();
      advance(1);
    });
    byId('reset').addEventListener('click', () => applyRule(simulation.rule));
    addAntButton.addEventListener('click', () => {
      addAnt(Math.floor(Math.random() * BOARD_SIZE), Math.floor(Math.random() * BOARD_SIZE));
    });
    board.addEventListener('click', ({ offsetX, offsetY }) => addAnt(squareAt(offsetX), squareAt(offsetY)));
    presetSelect.addEventListener('change', applyPreset);
    ruleInput.addEventListener('input', checkTyping);
    ruleInput.addEventListener('change', applyTypedRule);
    speedInput.addEventListener('input', updateSpeed);
  }

  // Browsers can restore form values on reload, so read the controls instead of assuming their defaults.
  updateSpeed();
  applyRule(parseRule(ruleInput.value) ?? 'RL');
  fitCanvas();
  addEventListeners();

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!prefersReducedMotion && !noAnimations.areAnimationsDisabled) play();
}

ready.all(start);
