/** One scene's town ambience and taps on the gesture-unlocked UI device. */
import { TOWN_AUDIO as audio } from "@vgdev/shared";
import { getAudioSettings, subscribeAudioSettings } from "./audio-settings";
import {
  buildingSound,
  townMix,
  type Listener,
  type Loop,
  type TownWorld,
} from "./town-mix";
import { uiSfx } from "./ui-sfx";

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  level: number;
  releaseAt: number;
}

export function installTownAudio(
  world: TownWorld,
  camera: () => Listener,
  active: () => boolean,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const voices = new Map<Loop, Voice>();
  const loading = new Map<string, Promise<AudioBuffer | undefined>>();
  const retry = new Map<string, number>();
  let wanted = new Map<Loop, number>();
  let master: GainNode | undefined;
  let volume = getAudioSettings().sfxPercent / 100;
  let lastTap = -Infinity;
  let ticket = 0;
  let currentTap: AudioBufferSourceNode | undefined;
  const enabled = () =>
    !signal.aborted && volume > 0 && !document.hidden && active();

  function output(ctx: AudioContext) {
    if (!master) {
      master = ctx.createGain();
      master.gain.value = volume;
      master.connect(ctx.destination);
    }
    return master;
  }

  // Retain promises only while decoding. Live sources own their own PCM.
  function load(ctx: AudioContext, key: string) {
    if (performance.now() < (retry.get(key) ?? 0)) return;
    const pending = loading.get(key);
    if (pending) return pending;
    const request = fetch(
      import.meta.env.BASE_URL + "assets/town-audio/" + key + ".wav",
      { signal },
    )
      .then((response) => {
        if (!response.ok) throw new Error(response.statusText);
        return response.arrayBuffer();
      })
      .then((bytes) => ctx.decodeAudioData(bytes))
      .catch((error) => {
        if (!signal.aborted) {
          retry.set(key, performance.now() + audio.retryMs);
          console.warn("Town audio unavailable:", key, error);
        }
        return undefined;
      })
      .finally(() => loading.delete(key));
    loading.set(key, request);
    return request;
  }

  function start(ctx: AudioContext, key: Loop, buffer: AudioBuffer) {
    const level = wanted.get(key) ?? 0;
    if (
      !enabled() ||
      ctx.state !== "running" ||
      level < audio.minGain ||
      voices.has(key)
    )
      return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    // The supplied files already crossfade their boundaries. Loop the entire WAV.
    source.loop = true;
    const gain = ctx.createGain();
    source.connect(gain).connect(output(ctx));
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(level, ctx.currentTime, audio.fadeSeconds);
    source.start(0, ctx.currentTime % buffer.duration);
    voices.set(key, { source, gain, level, releaseAt: Infinity });
  }

  function update() {
    const ctx = uiSfx.audioContext;
    if (!ctx) return;
    const audible = enabled() && ctx.state === "running";
    wanted = audible ? townMix(camera(), world) : new Map();
    const now = ctx.currentTime;
    if (!audible) {
      ticket++;
      if (currentTap) {
        currentTap.stop();
        currentTap = undefined;
      }
    }
    for (const [key, voice] of voices) {
      const target = wanted.get(key) ?? 0;
      const level = target < audio.minGain ? 0 : target;
      if (voice.level !== level) {
        voice.gain.gain.setTargetAtTime(level, now, audio.fadeSeconds);
        voice.level = level;
        voice.releaseAt = level ? Infinity : now + audio.releaseSeconds;
      }
      if (now >= voice.releaseAt || ctx.state !== "running") {
        voice.source.stop();
        voice.gain.disconnect();
        voices.delete(key);
      }
    }
    for (const [key, level] of [...wanted].sort((a, b) => b[1] - a[1])) {
      if (loading.size >= audio.maxLoopLoads) break;
      const path = "loops/" + key;
      if (level < audio.minGain || voices.has(key) || loading.has(path))
        continue;
      void load(ctx, path)?.then((buffer) => {
        if (buffer) start(ctx, key, buffer);
      });
    }
  }

  function select(assetId: string) {
    const key = buildingSound(assetId);
    const ctx = uiSfx.audioContext;
    const now = performance.now();
    if (!ctx || !key || !enabled() || now - lastTap < audio.selectionIntervalMs)
      return;
    lastTap = now;
    const id = ++ticket;
    void load(ctx, "select/" + key)?.then((buffer) => {
      if (!buffer || ticket !== id || !enabled()) return;
      currentTap?.stop();
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      gain.gain.value = audio.selectionGain;
      source.buffer = buffer;
      source.connect(gain).connect(output(ctx));
      currentTap = source;
      source.onended = () => {
        gain.disconnect();
        if (currentTap === source) currentTap = undefined;
      };
      source.start();
    });
  }

  const unsubscribe = subscribeAudioSettings(({ sfxPercent }) => {
    if (volume === sfxPercent / 100) return;
    volume = sfxPercent / 100;
    if (master)
      master.gain.setTargetAtTime(
        volume,
        master.context.currentTime,
        audio.volumeSeconds,
      );
    update();
  });
  document.addEventListener("visibilitychange", update, { signal });
  const timer = setInterval(update, audio.updateMs);
  return {
    select,
    dispose() {
      lifetime.abort();
      clearInterval(timer);
      unsubscribe();
      currentTap?.stop();
      for (const voice of voices.values()) voice.source.stop();
      voices.clear();
      master?.disconnect();
    },
  };
}
