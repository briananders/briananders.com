import type { SoundInstance } from '../_modules/sound.ts';

const ready = require('../_modules/document-ready.ts');
const Sound = require('../_modules/sound.ts') as new () => SoundInstance;

// Left to right is pitch in hertz; top to bottom is volume, louder at the bottom.
const FREQUENCY_RANGE: [number, number] = [95, 1000];
const VOLUME_RANGE: [number, number] = [0.1, 2];

/** Maps a 0-1 position onto a range. */
function scaleToRange(position: number, [low, high]: [number, number]): number {
  return (position * (high - low)) + low;
}

/** Reports whether a point falls inside a rectangle. */
function isInside(x: number, y: number, { left, top, width, height }: DOMRect): boolean {
  return x >= left && x < left + width && y >= top && y < top + height;
}

ready.document(() => {
  const pad = document.querySelector<HTMLElement>('pad-component')!;
  const waveformSelect = document.querySelector<HTMLSelectElement>('sound-pad select')!;
  const volumeLabel = document.getElementById('volume')!;
  const frequencyLabel = document.getElementById('frequency')!;
  const sound = new Sound();
  let mouseIsDown = false;

  /** Sets pitch and volume from the pointer's position on the pad. */
  function onMouseMove({ clientX, clientY }: MouseEvent): void {
    const bounds = pad.getBoundingClientRect();
    if (!isInside(clientX, clientY, bounds)) return;

    const frequency = scaleToRange((clientX - bounds.left) / bounds.width, FREQUENCY_RANGE);
    const volume = scaleToRange((clientY - bounds.top) / bounds.height, VOLUME_RANGE);
    sound.setFrequency(frequency);
    sound.setVolume(volume);
    frequencyLabel.textContent = String(frequency);
    volumeLabel.textContent = String(volume);
  }

  pad.addEventListener('mousedown', () => {
    mouseIsDown = true;
    sound.start();
  });
  document.addEventListener('mouseup', () => {
    mouseIsDown = false;
    sound.stop();
  });
  document.addEventListener('mousemove', onMouseMove);
  pad.addEventListener('mouseenter', () => {
    if (mouseIsDown) sound.start();
  });
  pad.addEventListener('mouseleave', () => sound.stop());
  waveformSelect.addEventListener('change', () => {
    sound.setType(waveformSelect.value as OscillatorType);
  });
});
