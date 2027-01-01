/**
 * Speed and pitch controls shared by the audio simulations
 * (/posts/polyrhythm/ and /posts/pendulum-wave/).
 *
 * Both controls are pure multipliers, which is what keeps each simulation
 * intact while it is being changed:
 *
 * - Speed scales the one clock every element reads. Every bounce or swing
 *   interval stretches by the same factor, so the ratios between elements,
 *   which are the polyrhythm, never change.
 * - Pitch transposes every tone by the same number of equal-tempered
 *   semitones, so the intervals between notes, which are the scale, never
 *   change either.
 *
 * The markup comes from `src/partials/playback-controls.ejs`; its element ids
 * are the contract with `bindPlaybackControls()`.
 */

const SEMITONES_PER_OCTAVE = 12;

// U+2212 rather than a hyphen, so the sign lines up with the plus sign.
const MINUS_SIGN = '−';

/** Element ids rendered by `src/partials/playback-controls.ejs`. */
const CONTROL_IDS = {
  speed: 'speed',
  speedValue: 'speed-value',
  pitch: 'pitch',
  pitchValue: 'pitch-value',
};

export interface PlaybackControlsOptions {
  /** Receives the new speed multiplier, and the starting value on bind. */
  onSpeedChange: (speed: number) => void;
  /** Receives the new transposition in semitones, and the starting value on bind. */
  onPitchChange: (semitones: number) => void;
  /** Where to look for the controls. Defaults to `document`. */
  root?: ParentNode;
}

export interface PlaybackState {
  speed: number;
  pitch: number;
}

interface RangeControl {
  input: HTMLInputElement;
  output: HTMLElement;
  format: (value: number) => string;
  describe?: (value: number) => string;
  onChange: (value: number) => void;
}

/**
 * Converts a transposition in equal-tempered semitones to a frequency ratio.
 *
 * @param {number} semitones - Steps up (positive) or down (negative).
 * @returns {number} The factor to multiply a frequency by: 0.5 for -12, 2 for +12.
 */
function semitoneRatio(semitones: number): number {
  return 2 ** (semitones / SEMITONES_PER_OCTAVE);
}

/**
 * Transposes a frequency by a number of semitones.
 *
 * @param {number} frequency - Frequency in Hz.
 * @param {number} semitones - Steps up (positive) or down (negative).
 * @returns {number} The transposed frequency in Hz.
 */
function transpose(frequency: number, semitones: number): number {
  return frequency * semitoneRatio(semitones);
}

/**
 * Formats a speed multiplier for display, trimming float noise from the slider
 * step (0.15000000000000002 reads as 0.15).
 *
 * @param {number} speed - Speed multiplier.
 * @returns {string} For example `0.25x` or `1x`.
 */
function formatSpeed(speed: number): string {
  return `${Number(speed.toFixed(2))}x`;
}

/**
 * Formats a transposition for display, with an explicit sign so up and down
 * read differently at a glance.
 *
 * @param {number} semitones - Steps up (positive) or down (negative).
 * @returns {string} For example `${MINUS_SIGN}12 st`, `0 st` or `+5 st`.
 */
function formatPitch(semitones: number): string {
  if (semitones === 0) {
    return '0 st';
  }
  const sign = semitones > 0 ? '+' : MINUS_SIGN;
  return `${sign}${Math.abs(semitones)} st`;
}

/**
 * Describes a transposition in words for assistive technology (`aria-valuetext`).
 *
 * @param {number} semitones - Steps up (positive) or down (negative).
 * @returns {string} For example `12 semitones down` or `1 semitone up`.
 */
function describePitch(semitones: number): string {
  if (semitones === 0) {
    return 'Original pitch';
  }
  const steps = Math.abs(semitones);
  const unit = steps === 1 ? 'semitone' : 'semitones';
  const direction = semitones > 0 ? 'up' : 'down';
  return `${steps} ${unit} ${direction}`;
}

/**
 * Reads a range input, shows its value, and reports it to the simulation.
 *
 * @param {RangeControl} control - The input, its output and callbacks.
 * @returns {number} The current value.
 */
function syncControl(control: RangeControl): number {
  const value = parseFloat(control.input.value);
  control.output.textContent = control.format(value);
  if (control.describe) {
    control.input.setAttribute('aria-valuetext', control.describe(value));
  }
  control.onChange(value);
  return value;
}

/**
 * Wires the speed and pitch sliders to a simulation.
 *
 * Reports both values once on bind, not only on `input`: browsers restore
 * form values on reload and back navigation, so the slider can start
 * somewhere other than its `value` attribute.
 *
 * @param {PlaybackControlsOptions} options - Callbacks and optional root.
 * @returns {PlaybackState | null} The starting values, or null when the
 *   page has no controls.
 */
function bindPlaybackControls(options: PlaybackControlsOptions): PlaybackState | null {
  const root = options.root || document;
  const speedInput = root.querySelector<HTMLInputElement>(`#${CONTROL_IDS.speed}`);
  const speedOutput = root.querySelector<HTMLElement>(`#${CONTROL_IDS.speedValue}`);
  const pitchInput = root.querySelector<HTMLInputElement>(`#${CONTROL_IDS.pitch}`);
  const pitchOutput = root.querySelector<HTMLElement>(`#${CONTROL_IDS.pitchValue}`);

  if (!speedInput || !speedOutput || !pitchInput || !pitchOutput) {
    return null;
  }

  const speedControl: RangeControl = {
    input: speedInput,
    output: speedOutput,
    format: formatSpeed,
    onChange: options.onSpeedChange,
  };
  const pitchControl: RangeControl = {
    input: pitchInput,
    output: pitchOutput,
    format: formatPitch,
    describe: describePitch,
    onChange: options.onPitchChange,
  };

  [speedControl, pitchControl].forEach((control) => {
    control.input.addEventListener('input', () => syncControl(control));
  });

  return {
    speed: syncControl(speedControl),
    pitch: syncControl(pitchControl),
  };
}

module.exports = {
  CONTROL_IDS,
  bindPlaybackControls,
  describePitch,
  formatPitch,
  formatSpeed,
  semitoneRatio,
  transpose,
};
