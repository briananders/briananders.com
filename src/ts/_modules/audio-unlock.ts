/**
 * Asks a stopped audio context to run again. iOS suspends contexts when the page is
 * backgrounded and interrupts them during calls.
 *
 * @param {AudioContext} context - Context to resume.
 * @returns {boolean} Whether the context was already running.
 */
function resumeAudio(context: AudioContext): boolean {
  if (context.state === 'running') {
    return true;
  }
  // iOS rejects while a call still holds the audio. Callers ask again on their next tone.
  context.resume().catch(() => undefined);
  return false;
}

/**
 * Lets a new audio context make sound on iOS. Call it synchronously from a click handler:
 * iOS only unlocks audio that starts during a user gesture, so sound first scheduled from
 * a timer stays silent.
 *
 * @param {AudioContext} context - Context created in the same handler.
 * @returns {void}
 */
function unlockAudio(context: AudioContext): void {
  const source = context.createBufferSource();
  // One silent sample is enough to count as playback.
  source.buffer = context.createBuffer(1, 1, context.sampleRate);
  source.connect(context.destination);
  source.start(0);
  resumeAudio(context);
}

module.exports = { resumeAudio, unlockAudio };
