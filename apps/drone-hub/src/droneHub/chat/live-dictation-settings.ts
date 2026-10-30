/** Fired when voice input settings are saved, from Settings or from live dictation's Queue/ASAP switch. */
export const VOICE_INPUT_SETTINGS_CHANGED_EVENT = 'drone-hub:voice-input-settings-changed';

export const LIVE_DICTATION_SILENCE_MILLIS_MIN = 500;
export const LIVE_DICTATION_SILENCE_MILLIS_MAX = 30_000;

export function formatLiveDictationSilence(millis: number): string {
  const seconds = millis / 1_000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
}
