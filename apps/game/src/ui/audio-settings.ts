/** Persisted audio settings: getAudioSettings, setAudioSettings and change subscription. */
import { UI_AUDIO } from "@vgdev/shared";

export interface AudioSettings {
  musicPercent: number;
  sfxPercent: number;
}

export const AUDIO_SETTINGS_KEY = "vgdev-town.audio";

const defaults: AudioSettings = {
  musicPercent: UI_AUDIO.defaultMusicPercent,
  sfxPercent: UI_AUDIO.defaultSfxPercent,
};

function percent(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : fallback;
}

export function parseAudioSettings(text: string | null): AudioSettings {
  try {
    const value = JSON.parse(text ?? "{}") as Partial<AudioSettings>;
    return {
      musicPercent: percent(value.musicPercent, defaults.musicPercent),
      sfxPercent: percent(value.sfxPercent, defaults.sfxPercent),
    };
  } catch {
    return { ...defaults };
  }
}

function read(): AudioSettings {
  try {
    return parseAudioSettings(
      globalThis.localStorage?.getItem(AUDIO_SETTINGS_KEY) ?? null,
    );
  } catch {
    return { ...defaults };
  }
}

let current = read();
const listeners = new Set<(settings: AudioSettings) => void>();

export function getAudioSettings(): AudioSettings {
  return { ...current };
}

export function setAudioSettings(patch: Partial<AudioSettings>): void {
  current = parseAudioSettings(JSON.stringify({ ...current, ...patch }));
  try {
    globalThis.localStorage?.setItem(
      AUDIO_SETTINGS_KEY,
      JSON.stringify(current),
    );
  } catch (error) {
    console.warn("Unable to save audio settings:", error);
  }
  for (const listener of listeners) listener(getAudioSettings());
}

export function subscribeAudioSettings(
  listener: (settings: AudioSettings) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
