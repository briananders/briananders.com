import type { DOMWindow } from 'jsdom';

/** One scheduled change to an audio parameter. */
export interface ScheduledValue {
  method: string;
  value: number;
  time: number;
}

/** Audio parameter that records its automation. */
export class RecordingAudioParam {
  value = 0;
  scheduled: ScheduledValue[] = [];

  /** Records an immediate change at a given time. */
  setValueAtTime(value: number, time: number): void {
    this.scheduled.push({ method: 'setValueAtTime', value, time });
  }

  /** Records a linear ramp ending at a given time. */
  linearRampToValueAtTime(value: number, time: number): void {
    this.scheduled.push({ method: 'linearRampToValueAtTime', value, time });
  }

  /** Records an exponential ramp, rejecting zero as browsers do. */
  exponentialRampToValueAtTime(value: number, time: number): void {
    if (value === 0) throw new RangeError('an exponential ramp cannot reach zero');
    this.scheduled.push({ method: 'exponentialRampToValueAtTime', value, time });
  }
}

/** Audio node that tracks its current outputs. */
export class RecordingAudioNode {
  outputs: unknown[] = [];

  /** Adds an output, ignoring repeats as browsers do. */
  connect(target: unknown): void {
    if (!this.outputs.includes(target)) this.outputs.push(target);
  }

  /** Removes an output, throwing when it isn't connected as browsers do. */
  disconnect(target: unknown): void {
    if (!this.outputs.includes(target)) throw new Error('InvalidAccessError: not connected');
    this.outputs = this.outputs.filter((output) => output !== target);
  }
}

/** Gain node with a recorded gain parameter. */
export class RecordingGain extends RecordingAudioNode {
  gain = new RecordingAudioParam();
}

/** Oscillator that records when it starts and stops, in seconds. */
export class RecordingOscillator extends RecordingAudioNode {
  type = '';
  frequency = new RecordingAudioParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  /** Records the start time. */
  start(): void {
    this.startedAt = Date.now() / 1000;
  }

  /** Records the stop time. */
  stop(): void {
    this.stoppedAt = Date.now() / 1000;
  }
}

/** Audio context whose clock follows the page's fake clock. */
export class RecordingAudioContext {
  destination = { name: 'destination' };
  oscillators: RecordingOscillator[] = [];
  gains: RecordingGain[] = [];

  /** Current time in seconds. */
  get currentTime(): number {
    return Date.now() / 1000;
  }

  /** Creates and remembers an oscillator. */
  createOscillator(): RecordingOscillator {
    const oscillator = new RecordingOscillator();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  /** Creates and remembers a gain node. */
  createGain(): RecordingGain {
    const gain = new RecordingGain();
    this.gains.push(gain);
    return gain;
  }

  /** Resolves at once: the stub is never suspended. */
  resume(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Installs the audio stub on a window and returns the list its new contexts are added to.
 */
export function installWebAudio(window: DOMWindow, name = 'AudioContext'): RecordingAudioContext[] {
  const contexts: RecordingAudioContext[] = [];
  /** Context that registers itself so tests can reach it. */
  class InstalledAudioContext extends RecordingAudioContext {
    constructor() {
      super();
      contexts.push(this);
    }
  }
  Object.assign(window, { [name]: InstalledAudioContext });
  return contexts;
}
