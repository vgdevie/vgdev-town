/** uiSfx: Web Audio player for interface sounds and the city flight sound, with volume. */
export type UiSfxName =
  | "tap"
  | "select"
  | "open"
  | "close"
  | "tick"
  | "on"
  | "off"
  | "confirm"
  | "flight";

import { UI_AUDIO } from "@vgdev/shared";
import {
  getAudioSettings,
  subscribeAudioSettings,
} from "./audio-settings";

const basePath = "/assets/ui-v4/audio/";
const files: Record<UiSfxName, string> = {
  tap: `${basePath}tap.wav`,
  select: `${basePath}select.wav`,
  open: `${basePath}open.wav`,
  close: `${basePath}close.wav`,
  tick: `${basePath}tick.wav`,
  on: `${basePath}on.wav`,
  off: `${basePath}off.wav`,
  confirm: `${basePath}confirm.wav`,
  flight: `${basePath}VGDev_Clouds_4s.wav`,
};

class UiSfx {
  private context?: AudioContext;
  private volume = 1;
  private master?: GainNode;
  private unlocked = false;
  private decoded = new Map<UiSfxName, Promise<AudioBuffer>>();
  private shortSources = new Set<AudioBufferSourceNode>();
  private flightSource?: AudioBufferSourceNode;
  private flightGain?: GainNode;
  private flightRequest = 0;

  /** City ambience shares the gesture-unlocked device, not the UI master gain. */
  get audioContext(): AudioContext | undefined {
    return this.unlocked ? this.context : undefined;
  }

  unlock(): void {
    if (typeof AudioContext === "undefined") return;
    this.context ??= new AudioContext();
    this.unlocked = true;
    if (this.context.state === "suspended") void this.context.resume();
  }

  /** Master level of all interface sounds, 0..1. */
  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    if (this.master) this.master.gain.value = this.volume;
    if (this.volume === 0) this.stopAll();
  }

  private output(context: AudioContext): GainNode {
    if (!this.master) {
      this.master = context.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(context.destination);
    }
    return this.master;
  }

  private decode(name: UiSfxName): Promise<AudioBuffer> | undefined {
    if (!this.unlocked || this.volume === 0) return undefined;
    if (typeof AudioContext === "undefined") return undefined;
    this.context ??= new AudioContext();
    let promise = this.decoded.get(name);
    if (!promise) {
      promise = fetch(files[name])
        .then((response) => {
          if (!response.ok) throw new Error(`UI SFX HTTP ${response.status}`);
          return response.arrayBuffer();
        })
        .then((data) =>
          this.context!.decodeAudioData(data),
        );
      this.decoded.set(name, promise);
    }
    return promise;
  }

  async play(name: UiSfxName): Promise<void> {
    if (name === "flight") return;
    const promise = this.decode(name);
    if (!promise) return;
    try {
      const buffer = await promise;
      if (this.volume === 0 || !this.context) return;
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.output(this.context));
      this.shortSources.add(source);
      source.addEventListener("ended", () => this.shortSources.delete(source));
      source.start();
    } catch (error) {
      console.warn("UI SFX unavailable:", error);
    }
  }

  async playFlight(): Promise<void> {
    this.stopFlight();
    const request = this.flightRequest;
    const promise = this.decode("flight");
    if (!promise) return;
    try {
      const buffer = await promise;
      // Stopped or restarted while the file was still decoding.
      if (request !== this.flightRequest) return;
      if (this.volume === 0 || !this.context) return;
      const source = this.context.createBufferSource();
      const gain = this.context.createGain();
      const limiter = this.context.createDynamicsCompressor();
      limiter.threshold.value = -3;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      gain.gain.value = UI_AUDIO.flightGain;
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(limiter);
      limiter.connect(this.output(this.context));
      this.flightSource = source;
      this.flightGain = gain;
      source.addEventListener("ended", () => {
        if (this.flightSource === source) this.stopFlight();
      });
      source.start();
    } catch (error) {
      console.warn("Flight UI SFX unavailable:", error);
    }
  }

  stopFlight(): void {
    this.flightRequest++;
    if (!this.flightSource || !this.context || !this.flightGain) return;
    const source = this.flightSource;
    const gain = this.flightGain;
    const now = this.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.08);
    source.stop(now + 0.09);
    this.flightSource = undefined;
    this.flightGain = undefined;
  }

  stopAll(): void {
    this.stopFlight();
    for (const source of this.shortSources) {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    }
    this.shortSources.clear();
  }
}

export const uiSfx = new UiSfx();
uiSfx.setVolume(getAudioSettings().sfxPercent / 100);
subscribeAudioSettings(({ sfxPercent }) => uiSfx.setVolume(sfxPercent / 100));
